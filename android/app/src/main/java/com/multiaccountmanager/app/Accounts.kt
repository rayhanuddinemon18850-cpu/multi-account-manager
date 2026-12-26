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
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("service", service)
        .put("emailLabel", emailLabel)
        .put("startUrl", startUrl)
        .put("group", group)

    companion object {
        fun fromJson(json: JSONObject): Account = Account(
            id = json.optString("id", UUID.randomUUID().toString()),
            name = json.optString("name"),
            service = json.optString("service", "custom"),
            emailLabel = json.optString("emailLabel"),
            startUrl = json.optString("startUrl"),
            group = json.optString("group"),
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

    companion object {
        private const val KEY = "accounts_json"
    }
}
