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
    /** Icon color as #RRGGBB, or "" for the service preset color. Synced. */
    var color: String = "",
    /** Custom icon letters (max 2), or "" for initials from name. Synced. */
    var icon: String = "",
    /** Pinned/favorite: shown in the top section. Synced. */
    var pinned: Boolean = false,
    /** Working set: in use now. Only working accounts can enter Ready
     *  to continue; waiting ones sit in the Working section. Synced. */
    var working: Boolean = false,
    /** Manual usage tracker: 0-100, or null when not tracked. Synced. */
    var usagePercent: Int? = null,
    /** Manual usage tracker: epoch millis when usage resets, 0 = unset. Synced. */
    var resetAt: Long = 0L,
    /** Manual usage tracker: short free-text status. Synced. */
    var usageNote: String = "",
    /** Second tracker, extra/referral tokens: 0-100, or null. Synced. */
    var extraUsagePercent: Int? = null,
    /** Second tracker: short note, e.g. referral balance. Synced. */
    var extraUsageNote: String = "",
    // Presence flags from the sync file (not persisted): an older sync
    // file without these fields must not wipe local tracker values,
    // while a present null/empty value means "cleared" and does.
    var usagePercentPresent: Boolean = true,
    var resetAtPresent: Boolean = true,
    var usageNotePresent: Boolean = true,
    var extraUsagePercentPresent: Boolean = true,
    var extraUsageNotePresent: Boolean = true,
    var workingPresent: Boolean = true,
    /** Epoch millis last opened on THIS device; never synced. */
    var lastUsedAt: Long = 0L,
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
        .put("color", color)
        .put("icon", icon)
        .put("pinned", pinned)
        .put("working", working)
        .put("usagePercent", usagePercent ?: JSONObject.NULL)
        .put("resetAt", if (resetAt > 0) SyncTime.toIso(resetAt) else "")
        .put("usageNote", usageNote)
        .put("extraUsagePercent", extraUsagePercent ?: JSONObject.NULL)
        .put("extraUsageNote", extraUsageNote)
        .put("lastUsedAt", lastUsedAt)
        .put("updatedAt", updatedAt)

    companion object {
        fun sanitizeColor(value: String): String {
            val v = value.trim().lowercase()
            return if (Regex("^#[0-9a-f]{6}$").matches(v)) v else ""
        }

        fun sanitizeIcon(value: String): String =
            value.trim().take(2).uppercase()

        /** 0-100 clamped, or null when unset/invalid. */
        fun sanitizeUsagePercent(value: Any?): Int? = when (value) {
            is Number -> value.toInt().coerceIn(0, 100)
            is String -> value.trim().toIntOrNull()?.coerceIn(0, 100)
            else -> null
        }

        fun sanitizeUsageNote(value: String): String = value.trim().take(80)

        fun fromJson(json: JSONObject): Account = Account(
            id = json.optString("id", UUID.randomUUID().toString()),
            name = json.optString("name"),
            service = json.optString("service", "custom"),
            emailLabel = json.optString("emailLabel"),
            // Sync file calls it "url"; local store calls it "startUrl".
            startUrl = json.optString("startUrl").ifEmpty { json.optString("url") },
            group = json.optString("group").ifEmpty { json.optString("category") },
            color = sanitizeColor(json.optString("color")),
            icon = sanitizeIcon(json.optString("icon")),
            pinned = json.optBoolean("pinned"),
            working = json.optBoolean("working"),
            usagePercent = sanitizeUsagePercent(json.opt("usagePercent")),
            resetAt = SyncTime.parseMillis(json.opt("resetAt")),
            usageNote = sanitizeUsageNote(json.optString("usageNote")),
            extraUsagePercent = sanitizeUsagePercent(json.opt("extraUsagePercent")),
            extraUsageNote = sanitizeUsageNote(json.optString("extraUsageNote")),
            usagePercentPresent = json.has("usagePercent"),
            resetAtPresent = json.has("resetAt"),
            usageNotePresent = json.has("usageNote"),
            extraUsagePercentPresent = json.has("extraUsagePercent"),
            extraUsageNotePresent = json.has("extraUsageNote"),
            workingPresent = json.has("working"),
            lastUsedAt = SyncTime.parseMillis(json.opt("lastUsedAt")),
            updatedAt = SyncTime.parseMillis(json.opt("updatedAt")),
        )
    }
}

/**
 * Appearance/list settings, persisted locally on this device only
 * (never synced). theme: system|dark|light; accent: #RRGGBB;
 * sort: pinned|name|recent|reset|usage; density: comfortable|compact;
 * fontSize: base text size in sp (13-18).
 */
const val DEFAULT_UPDATE_URL =
    "https://api.github.com/repos/rayhanuddinemon18850-cpu/multi-account-manager/releases/latest"

// Pre-1.0.1 builds defaulted to a releases repository that was never
// created, so update checks failed with HTTP 404. Installs that still
// have that old default saved are migrated to the real public
// repository; a genuinely custom URL is left untouched.
const val LEGACY_UPDATE_URL =
    "https://api.github.com/repos/rayhanuddinemon18850-cpu/multi-account-manager-releases/releases/latest"

fun migrateUpdateUrl(url: String): String {
    val value = url.trim()
    if (value.isEmpty()) return DEFAULT_UPDATE_URL
    if (value.trimEnd('/').equals(LEGACY_UPDATE_URL, ignoreCase = true)) {
        return DEFAULT_UPDATE_URL
    }
    return value
}

data class AppSettings(
    var theme: String = "system",
    var accent: String = "#7c5cff",
    var sort: String = "pinned",
    var density: String = "comfortable",
    var fontSize: Int = 15,
    var showEmail: Boolean = true,
    // Auto-update check link (local only, editable in Settings).
    var updateUrl: String = DEFAULT_UPDATE_URL,
) {
    fun sanitized(): AppSettings = AppSettings(
        theme = if (theme in listOf("system", "dark", "light")) theme else "system",
        accent = Account.sanitizeColor(accent).ifEmpty { "#7c5cff" },
        sort = if (sort in listOf("pinned", "name", "recent", "reset", "usage")) sort else "pinned",
        density = if (density in listOf("comfortable", "compact")) density else "comfortable",
        fontSize = fontSize.coerceIn(13, 18),
        showEmail = showEmail,
        updateUrl = updateUrl.trim().take(500).let {
            when {
                it.isEmpty() -> DEFAULT_UPDATE_URL
                it.startsWith("https://") || it.startsWith("http://") -> migrateUpdateUrl(it)
                else -> DEFAULT_UPDATE_URL
            }
        },
    )
}

val ACCENT_COLORS: List<Pair<String, String>> = listOf(
    "Purple" to "#7c5cff",
    "Blue" to "#2563eb",
    "Teal" to "#0ea5a4",
    "Green" to "#16a34a",
    "Orange" to "#d97706",
    "Red" to "#dc2626",
    "Pink" to "#db2777",
    "Gray" to "#64748b",
)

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

    fun loadSettings(): AppSettings = AppSettings(
        theme = prefs.getString("set_theme", "system") ?: "system",
        accent = prefs.getString("set_accent", "#7c5cff") ?: "#7c5cff",
        sort = prefs.getString("set_sort", "pinned") ?: "pinned",
        density = prefs.getString("set_density", "comfortable") ?: "comfortable",
        fontSize = prefs.getInt("set_font_size", 15),
        showEmail = prefs.getBoolean("set_show_email", true),
        updateUrl = prefs.getString("set_update_url", DEFAULT_UPDATE_URL) ?: DEFAULT_UPDATE_URL,
    ).sanitized()

    fun saveSettings(settings: AppSettings) {
        val s = settings.sanitized()
        prefs.edit()
            .putString("set_theme", s.theme)
            .putString("set_accent", s.accent)
            .putString("set_sort", s.sort)
            .putString("set_density", s.density)
            .putInt("set_font_size", s.fontSize)
            .putBoolean("set_show_email", s.showEmail)
            .putString("set_update_url", s.updateUrl)
            .apply()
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
