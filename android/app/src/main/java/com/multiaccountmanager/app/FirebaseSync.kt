package com.multiaccountmanager.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Firebase account system via plain REST (no Firebase SDK, no new
 * dependencies — HttpURLConnection like the update check already uses):
 *   - Auth: Identity Toolkit REST (email/password register + login),
 *     Secure Token REST for refresh-token exchange.
 *   - Data: Firestore REST, one document per user: users/{uid}. The
 *     document holds the SAME whitelisted account-list payload the
 *     account-list sync uses (AccountListSync.buildPayload), stored as
 *     a JSON string field. Passwords, session cookies and GeckoView
 *     storage NEVER leave the device; each device signs in to each
 *     service separately. The Firebase password itself is only sent to
 *     Google's auth endpoint and is never stored anywhere in the app.
 *   - Merge: per AccountListSync.merge (per id, newer updatedAt
 *     wins, deletions travel as tombstones).
 *
 * Only the refresh token is persisted, encrypted with an Android
 * KeyStore AES-GCM key, in private SharedPreferences. When not logged
 * in, or when FirebaseConfig still has TODO placeholders, everything
 * works local-only exactly as before. All network calls block; call
 * from a background thread (MainActivity uses plain Threads).
 */
class FirebaseSync(context: Context) {

    private val prefs = context.getSharedPreferences("firebase", Context.MODE_PRIVATE)

    var uid: String = prefs.getString(KEY_UID, "") ?: ""
        private set
    var email: String = prefs.getString(KEY_EMAIL, "") ?: ""
        private set
    private var refreshToken: String = decrypt(prefs.getString(KEY_REFRESH, "") ?: "")
    private var idToken: String = ""
    private var idTokenExpiresAt: Long = 0L

    var lastSyncAt: Long
        get() = prefs.getLong(KEY_LAST_SYNC, 0L)
        private set(value) { prefs.edit().putLong(KEY_LAST_SYNC, value).apply() }
    var lastError: String = ""
        private set
    var emailVerified: Boolean = prefs.getBoolean(KEY_VERIFIED, false)
        private set

    val configured: Boolean get() = FirebaseConfig.isConfigured
    val loggedIn: Boolean get() = uid.isNotEmpty() && refreshToken.isNotEmpty()

    // ------------------------------------------------------------- auth

    fun register(emailInput: String, password: String) =
        authenticate("signUp", emailInput, password)

    fun login(emailInput: String, password: String) =
        authenticate("signInWithPassword", emailInput, password)

    private fun authenticate(action: String, emailInput: String, password: String) {
        requireConfigured()
        if (emailInput.isBlank()) throw IllegalStateException("Enter your email.")
        val cleanEmail = normalizeGmailAddress(emailInput)
            ?: throw IllegalStateException(GMAIL_ONLY_MESSAGE)
        if (password.isEmpty()) throw IllegalStateException("Enter a password.")
        val body = JSONObject()
            .put("email", cleanEmail)
            .put("password", password)
            .put("returnSecureToken", true)
        val (status, json) = requestJson(
            "https://identitytoolkit.googleapis.com/v1/accounts:$action" +
                "?key=${enc(FirebaseConfig.API_KEY)}",
            method = "POST",
            body = body.toString(),
            contentType = "application/json",
        )
        if (status !in 200..299 || json == null || json.optString("localId").isEmpty()) {
            throw IllegalStateException(
                friendlyError(
                    json?.optJSONObject("error")?.optString("message"),
                    if (action == "signUp") "Could not register." else "Could not log in."
                )
            )
        }
        emailVerified = false
        uid = json.optString("localId")
        email = json.optString("email", cleanEmail)
        refreshToken = json.optString("refreshToken")
        idToken = json.optString("idToken")
        idTokenExpiresAt = System.currentTimeMillis() +
            (json.optLong("expiresIn", 3600L)) * 1000L
        lastError = ""
        saveAuth()
        // Best effort: new accounts get a verification email right
        // away; logins refresh the verified flag. Never blocks login.
        try {
            if (action == "signUp") sendEmailVerification()
            else refreshEmailVerified()
        } catch (e: Exception) { /* resend/check stays in the UI */ }
    }

    /** Password reset email (Gmail only, same rule as login). */
    fun sendPasswordReset(emailInput: String) {
        requireConfigured()
        val cleanEmail = normalizeGmailAddress(emailInput)
            ?: throw IllegalStateException(GMAIL_ONLY_MESSAGE)
        val body = JSONObject()
            .put("requestType", "PASSWORD_RESET")
            .put("email", cleanEmail)
        val (status, json) = requestJson(
            "https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode" +
                "?key=${enc(FirebaseConfig.API_KEY)}",
            method = "POST", body = body.toString(),
            contentType = "application/json",
        )
        if (status !in 200..299) throw IllegalStateException(
            friendlyError(
                json?.optJSONObject("error")?.optString("message"),
                "Could not send the password reset email."
            )
        )
    }

    /** (Re)send the verification email to the logged-in address. */
    fun sendEmailVerification() {
        requireConfigured()
        if (!loggedIn) throw IllegalStateException("Log in first.")
        val body = JSONObject()
            .put("requestType", "VERIFY_EMAIL")
            .put("idToken", freshIdToken())
        val (status, json) = requestJson(
            "https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode" +
                "?key=${enc(FirebaseConfig.API_KEY)}",
            method = "POST", body = body.toString(),
            contentType = "application/json",
        )
        if (status !in 200..299) throw IllegalStateException(
            friendlyError(
                json?.optJSONObject("error")?.optString("message"),
                "Could not send the verification email."
            )
        )
    }

    /** Ask Firebase whether the logged-in email is verified yet. */
    fun refreshEmailVerified(): Boolean {
        requireConfigured()
        if (!loggedIn) throw IllegalStateException("Log in first.")
        val body = JSONObject().put("idToken", freshIdToken())
        val (status, json) = requestJson(
            "https://identitytoolkit.googleapis.com/v1/accounts:lookup" +
                "?key=${enc(FirebaseConfig.API_KEY)}",
            method = "POST", body = body.toString(),
            contentType = "application/json",
        )
        if (status !in 200..299) throw IllegalStateException(
            friendlyError(
                json?.optJSONObject("error")?.optString("message"),
                "Could not check verification status."
            )
        )
        val user = json?.optJSONArray("users")?.optJSONObject(0)
        emailVerified = user?.optBoolean("emailVerified") ?: false
        prefs.edit().putBoolean(KEY_VERIFIED, emailVerified).apply()
        return emailVerified
    }

    fun logout() {
        uid = ""
        email = ""
        refreshToken = ""
        idToken = ""
        idTokenExpiresAt = 0L
        lastError = ""
        emailVerified = false
        prefs.edit().remove(KEY_UID).remove(KEY_EMAIL).remove(KEY_REFRESH)
            .remove(KEY_LAST_SYNC).remove(KEY_VERIFIED).apply()
    }

    private fun saveAuth() {
        prefs.edit()
            .putString(KEY_UID, uid)
            .putString(KEY_EMAIL, email)
            .putString(KEY_REFRESH, encrypt(refreshToken))
            .apply()
    }

    private fun freshIdToken(): String {
        if (!loggedIn) throw IllegalStateException("Not logged in.")
        if (idToken.isNotEmpty() &&
            System.currentTimeMillis() < idTokenExpiresAt - 60_000L
        ) return idToken
        val (status, json) = requestJson(
            "https://securetoken.googleapis.com/v1/token" +
                "?key=${enc(FirebaseConfig.API_KEY)}",
            method = "POST",
            body = "grant_type=refresh_token&refresh_token=${enc(refreshToken)}",
            contentType = "application/x-www-form-urlencoded",
        )
        if (status !in 200..299 || json == null || json.optString("id_token").isEmpty()) {
            val code = json?.optJSONObject("error")?.optString("message") ?: ""
            if (code.substringBefore(' ') in DEAD_TOKEN_CODES) {
                logout() // dead refresh token: back to local-only
            }
            throw IllegalStateException(
                friendlyError(code, "Your login expired. Log in again.")
            )
        }
        idToken = json.optString("id_token")
        idTokenExpiresAt = System.currentTimeMillis() +
            (json.optLong("expires_in", 3600L)) * 1000L
        val rotated = json.optString("refresh_token")
        if (rotated.isNotEmpty() && rotated != refreshToken) {
            refreshToken = rotated
            saveAuth()
        }
        return idToken
    }

    // ------------------------------------------------------------- sync

    /**
     * Read users/{uid} -> merge with local list (updatedAt/tombstones)
     * -> save locally -> write merged result back, so devices converge.
     * Returns removed account ids, or null when logged out / not
     * configured (local-only mode). Blocking; background thread only.
     */
    fun syncNow(store: AccountStore, accounts: MutableList<Account>): List<String>? {
        if (!configured || !loggedIn) return null
        try {
            val token = freshIdToken()
            val docUrl = "https://firestore.googleapis.com/v1/projects/" +
                "${enc(FirebaseConfig.PROJECT_ID)}/databases/(default)/documents/users/${enc(uid)}"
            val (getStatus, getJson) = requestJson(docUrl, bearer = token)
            var remoteRaw = ""
            val remote: Pair<List<Account>, List<Tombstone>> = when {
                getStatus == 404 -> emptyList<Account>() to emptyList() // first sync
                getStatus in 200..299 -> {
                    val raw = getJson?.optJSONObject("fields")
                        ?.optJSONObject("payload")?.optString("stringValue") ?: ""
                    remoteRaw = raw
                    AccountListSync.parsePayload(raw)
                }
                else -> throw IllegalStateException(
                    "Firestore read failed: " + (
                        getJson?.optJSONObject("error")?.optString("message")
                            ?.ifEmpty { null } ?: "HTTP $getStatus"
                        )
                )
            }
            val merged = AccountListSync.merge(
                accounts, store.loadTombstones(), remote.first, remote.second
            )
            accounts.clear()
            accounts.addAll(merged.accounts)
            store.save(accounts)
            store.saveTombstones(merged.tombstones)

            // Meta merge: newer categories/hidden/custom-presets wins.
            val localSettings = store.loadSettings()
            val remoteMeta = AccountListSync.parseMeta(remoteRaw)
            val mergedSettings = if (remoteMeta != null &&
                remoteMeta.metaUpdatedAt > localSettings.metaUpdatedAt) {
                localSettings.copy(
                    categories = remoteMeta.categories,
                    hiddenServices = remoteMeta.hiddenServices,
                    hiddenCategories = remoteMeta.hiddenCategories,
                    customPresets = remoteMeta.customPresets,
                    accountOrder = remoteMeta.accountOrder,
                    metaUpdatedAt = remoteMeta.metaUpdatedAt,
                )
            } else localSettings
            store.saveSettings(mergedSettings)
            val payload = AccountListSync.buildPayload(
                merged.accounts, merged.tombstones, mergedSettings)
            val document = JSONObject().put(
                "fields", JSONObject()
                    .put("version", JSONObject().put("integerValue", "1"))
                    .put("app", JSONObject().put("stringValue", "multi-account-manager"))
                    .put("payload", JSONObject().put("stringValue", payload.toString()))
                    .put(
                        "updatedAt",
                        JSONObject().put(
                            "timestampValue",
                            SyncTime.toIso(System.currentTimeMillis())
                        )
                    )
            )
            val (patchStatus, patchJson) = requestJson(
                docUrl, method = "PATCH", body = document.toString(),
                contentType = "application/json", bearer = token,
            )
            if (patchStatus !in 200..299) {
                throw IllegalStateException(
                    "Firestore write failed: " + (
                        patchJson?.optJSONObject("error")?.optString("message")
                            ?.ifEmpty { null } ?: "HTTP $patchStatus"
                        )
                )
            }
            lastSyncAt = System.currentTimeMillis()
            lastError = ""
            return merged.removedIds
        } catch (e: Exception) {
            lastError = e.message ?: "Firebase sync failed."
            throw e
        }
    }

    // ------------------------------------------------------------- http

    private fun requireConfigured() {
        if (!configured) throw IllegalStateException(
            "Firebase sync is not set up yet (config placeholders not filled in)."
        )
    }

    private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

    /** Returns (HTTP status, parsed JSON body or null). */
    private fun requestJson(
        url: String,
        method: String = "GET",
        body: String? = null,
        contentType: String? = null,
        bearer: String? = null,
    ): Pair<Int, JSONObject?> {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 15_000
            conn.readTimeout = 30_000
            if (bearer != null) conn.setRequestProperty("Authorization", "Bearer $bearer")
            if (body != null) {
                conn.doOutput = true
                if (contentType != null) conn.setRequestProperty("Content-Type", contentType)
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
            val json = try {
                if (text.isBlank()) null else JSONObject(text)
            } catch (e: Exception) {
                null
            }
            return status to json
        } catch (e: java.io.IOException) {
            throw IllegalStateException("Could not reach Firebase (offline?). ${e.message}")
        } finally {
            conn.disconnect()
        }
    }

    // ------------------------------------------- refresh-token encryption
    // AES-GCM with a key that never leaves the Android KeyStore.
    // Stored form: base64(iv) + ":" + base64(ciphertext).

    private fun keyStoreKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let {
            return it.secretKey
        }
        val generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore"
        )
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        )
        return generator.generateKey()
    }

    private fun encrypt(plain: String): String {
        if (plain.isEmpty()) return ""
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, keyStoreKey())
            val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
            val data = Base64.encodeToString(
                cipher.doFinal(plain.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP
            )
            "$iv:$data"
        } catch (e: Exception) {
            "" // cannot store safely -> stay logged out next start
        }
    }

    private fun decrypt(stored: String): String {
        if (stored.isEmpty() || !stored.contains(':')) return ""
        return try {
            val (ivPart, dataPart) = stored.split(':', limit = 2)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE, keyStoreKey(),
                GCMParameterSpec(128, Base64.decode(ivPart, Base64.NO_WRAP))
            )
            String(
                cipher.doFinal(Base64.decode(dataPart, Base64.NO_WRAP)),
                Charsets.UTF_8
            )
        } catch (e: Exception) {
            ""
        }
    }

    companion object {
        const val GMAIL_ONLY_MESSAGE = "Please use a Gmail address."

        /**
         * Only real Gmail addresses may register/log in; every other
         * domain (including temp-mail domains) is rejected before any
         * network call. googlemail.com is the same mailbox as
         * gmail.com, and Gmail ignores dots and +tags in the local
         * part, so canonicalize all of those to one address.
         */
        fun normalizeGmailAddress(emailInput: String): String? {
            val clean = emailInput.trim().lowercase()
            val match = Regex("^([a-z0-9._%+\\-]+)@(gmail\\.com|googlemail\\.com)$")
                .matchEntire(clean) ?: return null
            val rawLocal = match.groupValues[1].substringBefore('+')
            if (rawLocal.isEmpty() || rawLocal.startsWith(".") ||
                rawLocal.endsWith(".") || rawLocal.contains("..")
            ) return null
            val local = rawLocal.replace(".", "")
            if (local.isEmpty()) return null
            return "$local@gmail.com"
        }

        fun isGmailAddress(emailInput: String): Boolean =
            normalizeGmailAddress(emailInput) != null

        private const val KEY_UID = "uid"
        private const val KEY_EMAIL = "email"
        private const val KEY_REFRESH = "refresh_token_enc"
        private const val KEY_LAST_SYNC = "last_sync_at"
        private const val KEY_VERIFIED = "email_verified"
        private const val KEY_ALIAS = "multi-account-manager-firebase"
        private val DEAD_TOKEN_CODES = setOf(
            "TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "USER_NOT_FOUND", "USER_DISABLED"
        )

        fun friendlyError(code: String?, fallback: String): String =
            when (code?.substringBefore(' ')) {
                "EMAIL_EXISTS" ->
                    "An account with this email already exists. Log in instead."
                "EMAIL_NOT_FOUND" -> "No account with this email. Register first."
                "INVALID_PASSWORD" -> "Wrong password."
                "INVALID_LOGIN_CREDENTIALS" -> "Wrong email or password."
                "INVALID_EMAIL" -> "That email address is not valid."
                "WEAK_PASSWORD" -> "Password is too weak (at least 6 characters)."
                "MISSING_PASSWORD" -> "Enter a password."
                "USER_DISABLED" -> "This account has been disabled."
                "TOO_MANY_ATTEMPTS_TRY_LATER" ->
                    "Too many attempts. Wait a bit and try again."
                "TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "USER_NOT_FOUND" ->
                    "Your login expired. Log in again."
                else -> fallback
            }
    }
}
