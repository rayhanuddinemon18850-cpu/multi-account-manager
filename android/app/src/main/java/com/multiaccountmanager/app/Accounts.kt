package com.multiaccountmanager.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

data class Preset(val id: String, val name: String, val url: String, val color: Int)

object Presets {
    val all: List<Preset> = listOf(
        Preset("muse", "Muse", "https://muse.ai", 0xFF7C5CFF.toInt()),
        Preset("claude", "Claude", "https://claude.ai", 0xFFD97757.toInt()),
        Preset("google", "Google", "https://accounts.google.com", 0xFF4285F4.toInt()),
        Preset("gmail", "Gmail", "https://mail.google.com", 0xFFEA4335.toInt()),
        Preset("cartesia", "Cartesia", "https://play.cartesia.ai", 0xFF0EA5A4.toInt()),
        Preset("fish-audio", "Fish Audio", "https://fish.audio", 0xFF2563EB.toInt()),
        Preset("facebook", "Facebook", "https://www.facebook.com", 0xFF1877F2.toInt()),
        Preset("custom", "Custom URL", "", 0xFF64748B.toInt()),
    )

    fun byId(id: String): Preset = all.firstOrNull { it.id == id } ?: all.last()
}

/**
 * One saved account. Note there is deliberately NO password field: the app
 * never stores passwords. The login lives only in this account's isolated
 * GeckoView session context (contextId = account id).
 */
data class Account(
    val id: String = UUID.randomUUID().toString(),
    var name: String,
    var service: String,
    var emailLabel: String,
    var startUrl: String,
    var group: String = "",
    /** Epoch millis of last add/edit; Drive-folder sync merge key. */
    var updatedAt: Long = System.currentTimeMillis(),
) {
    /** Alias kept in the sync file alongside group (same value). */
    val category: String get() = group

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("service", service)
        .put("emailLabel", emailLabel)
        .put("startUrl", startUrl)
        .put("group", group)
        .put("category", group)
        .put("updatedAt", updatedAt)

    companion object {
        fun fromJson(json: JSONObject): Account = Account(
            id = json.optString("id", UUID.randomUUID().toString()),
            name = json.optString("name"),
            service = json.optString("service", "custom"),
            emailLabel = json.optString("emailLabel"),
            // Sync file calls it "url"; local store calls it "startUrl".
            startUrl = json.optString("startUrl").ifEmpty { json.optString("url") },
            group = json.optString("group").ifEmpty { json.optString("category") },
            updatedAt = SyncTime.parseMillis(json.opt("updatedAt")),
        )
    }
}

/** A deletion marker so Drive sync propagates deletes (see Sync.kt). */
data class Tombstone(val id: String, val updatedAt: Long) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("deleted", true)
        .put("updatedAt", SyncTime.toIso(updatedAt))

    companion object {
        fun fromJson(json: JSONObject): Tombstone = Tombstone(
            id = json.optString("id"),
            updatedAt = SyncTime.parseMillis(json.opt("updatedAt")),
        )
    }
}

/** Account metadata persisted as JSON in SharedPreferences. */
class AccountStore(context: Context) {
    private val prefs = context.getSharedPreferences("accounts", Context.MODE_PRIVATE)

    fun load(): MutableList<Account> {
        val raw = prefs.getString(KEY, null) ?: return mutableListOf()
        return try {
            val array = JSONArray(raw)
            MutableList(array.length()) { i -> Account.fromJson(array.getJSONObject(i)) }
        } catch (e: Exception) {
            mutableListOf()
        }
    }

    fun save(accounts: List<Account>) {
        val array = JSONArray()
        accounts.forEach { array.put(it.toJson()) }
        prefs.edit().putString(KEY, array.toString()).apply()
    }

    fun loadTombstones(): MutableList<Tombstone> {
        val raw = prefs.getString(TOMBSTONE_KEY, null) ?: return mutableListOf()
        return try {
            val array = JSONArray(raw)
            MutableList(array.length()) { i -> Tombstone.fromJson(array.getJSONObject(i)) }
                .filter { it.id.isNotEmpty() }.toMutableList()
        } catch (e: Exception) {
            mutableListOf()
        }
    }

    fun saveTombstones(tombstones: List<Tombstone>) {
        val array = JSONArray()
        tombstones.forEach { array.put(it.toJson()) }
        prefs.edit().putString(TOMBSTONE_KEY, array.toString()).apply()
    }

    /** SAF tree URI (as string) of the chosen Google Drive sync folder. */
    var syncFolderUri: String?
        get() = prefs.getString(SYNC_FOLDER_KEY, null)
        set(value) {
            prefs.edit().apply {
                if (value == null) remove(SYNC_FOLDER_KEY) else putString(SYNC_FOLDER_KEY, value)
            }.apply()
        }

    var lastSyncAt: Long
        get() = prefs.getLong(LAST_SYNC_KEY, 0L)
        set(value) { prefs.edit().putLong(LAST_SYNC_KEY, value).apply() }

    companion object {
        private const val KEY = "accounts_json"
        private const val TOMBSTONE_KEY = "tombstones_json"
        private const val SYNC_FOLDER_KEY = "sync_folder_uri"
        private const val LAST_SYNC_KEY = "last_sync_at"
    }
}
