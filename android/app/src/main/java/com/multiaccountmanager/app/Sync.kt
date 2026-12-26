package com.multiaccountmanager.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/**
 * Google Drive *folder* sync (no OAuth, no client secrets).
 *
 * The user picks the same Drive folder the PC app uses, via Android's
 * Storage Access Framework folder picker (ACTION_OPEN_DOCUMENT_TREE).
 * Google Drive's own app syncs that folder; this app only reads/writes
 * one small file in it: [SYNC_FILENAME].
 *
 * Only the account LIST is synced: id, name, service, url, group,
 * category (plus emailLabel, a display label, the display customization
 * color/icon/pinned/working, the manual usage tracker
 * usagePercent/resetAt/usageNote, the extra/referral-token tracker
 * extraUsagePercent/extraUsageNote, and updatedAt for merging). Passwords, session
 * cookies, GeckoView storage and the local lastUsedAt are NEVER
 * written to the sync file — each device signs in separately.
 *
 * Merge rule (same as pc/src/sync.js): per account id, the copy with the
 * newer updatedAt wins. Deletions travel as tombstones so a deleted
 * account does not reappear from the other device.
 */
object SyncTime {
    /** Accepts epoch millis (number) or an ISO-8601 string. */
    fun parseMillis(value: Any?): Long = when (value) {
        is Number -> value.toLong()
        is String -> try {
            Instant.parse(value).toEpochMilli()
        } catch (e: Exception) {
            value.toLongOrNull() ?: 0L
        }
        else -> 0L
    }

    fun toIso(millis: Long): String =
        Instant.ofEpochMilli(if (millis > 0) millis else System.currentTimeMillis()).toString()
}

object DriveFolderSync {
    const val SYNC_FILENAME = "multi-account-manager-sync.json"

    data class MergeResult(
        val accounts: MutableList<Account>,
        val tombstones: MutableList<Tombstone>,
        val removedIds: List<String>,
    )

    /** Whitelisted sync representation — nothing secret can leak in. */
    fun buildPayload(accounts: List<Account>, tombstones: List<Tombstone>): JSONObject {
        val accountArray = JSONArray()
        for (account in accounts) {
            accountArray.put(
                JSONObject()
                    .put("id", account.id)
                    .put("name", account.name)
                    .put("service", account.service)
                    .put("url", account.startUrl)
                    .put("emailLabel", account.emailLabel)
                    .put("group", account.group)
                    .put("category", account.group)
                    .put("color", account.color)
                    .put("icon", account.icon)
                    .put("pinned", account.pinned)
                    .put("working", account.working)
                    .put("usagePercent", account.usagePercent ?: JSONObject.NULL)
                    .put("resetAt", if (account.resetAt > 0) SyncTime.toIso(account.resetAt) else "")
                    .put("usageNote", account.usageNote)
                    .put("extraUsagePercent", account.extraUsagePercent ?: JSONObject.NULL)
                    .put("extraUsageNote", account.extraUsageNote)
                    .put("updatedAt", SyncTime.toIso(account.updatedAt))
            )
        }
        val tombstoneArray = JSONArray()
        tombstones.forEach { tombstoneArray.put(it.toJson()) }
        return JSONObject()
            .put("version", 1)
            .put("app", "multi-account-manager")
            .put("updatedAt", SyncTime.toIso(System.currentTimeMillis()))
            .put("accounts", accountArray)
            .put("tombstones", tombstoneArray)
    }

    fun parsePayload(raw: String?): Pair<List<Account>, List<Tombstone>> {
        if (raw.isNullOrBlank()) return emptyList<Account>() to emptyList()
        val root = JSONObject(raw)
        val accountArray = root.optJSONArray("accounts") ?: JSONArray()
        val accounts = mutableListOf<Account>()
        val tombstones = mutableListOf<Tombstone>()
        for (i in 0 until accountArray.length()) {
            val item = accountArray.optJSONObject(i) ?: continue
            if (item.optString("id").isEmpty()) continue
            if (item.optBoolean("deleted")) tombstones.add(Tombstone.fromJson(item))
            else accounts.add(Account.fromJson(item))
        }
        val tombstoneArray = root.optJSONArray("tombstones") ?: JSONArray()
        for (i in 0 until tombstoneArray.length()) {
            val item = tombstoneArray.optJSONObject(i) ?: continue
            if (item.optString("id").isNotEmpty()) tombstones.add(Tombstone.fromJson(item))
        }
        return accounts to tombstones
    }

    /** Pure merge, mirroring mergeAccounts() in pc/src/sync.js. */
    fun merge(
        localAccounts: List<Account>,
        localTombstones: List<Tombstone>,
        remoteAccounts: List<Account>,
        remoteTombstones: List<Tombstone>,
    ): MergeResult {
        val byId = LinkedHashMap<String, Account>()
        for (account in localAccounts) byId[account.id] = account
        for (remote in remoteAccounts) {
            val existing = byId[remote.id]
            if (existing == null || remote.updatedAt > existing.updatedAt) {
                // Keep a local email label if the sync copy has none.
                if (remote.emailLabel.isEmpty() && existing != null) {
                    remote.emailLabel = existing.emailLabel
                }
                // lastUsedAt is per-device: never let a sync overwrite it.
                if (existing != null) remote.lastUsedAt = existing.lastUsedAt
                // Older sync file without tracker fields: keep local values.
                // Present-but-null/empty means cleared on the other device.
                if (existing != null) {
                    if (!remote.usagePercentPresent) remote.usagePercent = existing.usagePercent
                    if (!remote.resetAtPresent) remote.resetAt = existing.resetAt
                    if (!remote.usageNotePresent) remote.usageNote = existing.usageNote
                    if (!remote.extraUsagePercentPresent) remote.extraUsagePercent = existing.extraUsagePercent
                    if (!remote.extraUsageNotePresent) remote.extraUsageNote = existing.extraUsageNote
                    if (!remote.workingPresent) remote.working = existing.working
                }
                byId[remote.id] = remote
            }
        }

        val tombById = LinkedHashMap<String, Tombstone>()
        for (tombstone in localTombstones + remoteTombstones) {
            val existing = tombById[tombstone.id]
            if (existing == null || tombstone.updatedAt > existing.updatedAt) {
                tombById[tombstone.id] = tombstone
            }
        }

        val removedIds = mutableListOf<String>()
        val iterator = tombById.entries.iterator()
        while (iterator.hasNext()) {
            val (id, tombstone) = iterator.next()
            val account = byId[id]
            when {
                account != null && tombstone.updatedAt >= account.updatedAt -> {
                    byId.remove(id)
                    removedIds.add(id)
                }
                account != null -> iterator.remove() // account newer than delete
            }
        }

        val accounts = byId.values
            .filter { it.name.isNotBlank() && (it.startUrl.startsWith("http://") || it.startUrl.startsWith("https://")) }
            .sortedWith(
                compareByDescending<Account> { it.pinned }
                    .thenBy { it.group.lowercase() }
                    .thenBy { it.name.lowercase() }
            )
            .toMutableList()
        return MergeResult(accounts, tombById.values.toMutableList(), removedIds)
    }

    /**
     * Read remote -> merge -> save locally -> write merged result back.
     * Runs blocking I/O; call from a background thread.
     * Returns ids removed locally by the merge (close their sessions).
     */
    fun syncNow(context: Context, store: AccountStore, accounts: MutableList<Account>): List<String> {
        val treeUriString = store.syncFolderUri
            ?: throw IllegalStateException("Choose a Google Drive sync folder first.")
        val treeUri = Uri.parse(treeUriString)
        val resolver = context.contentResolver

        val existingFile = findSyncFile(context, treeUri)
        val remoteRaw = existingFile?.let { uri ->
            resolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }
        }
        val (remoteAccounts, remoteTombstones) = parsePayload(remoteRaw)

        val merged = merge(accounts, store.loadTombstones(), remoteAccounts, remoteTombstones)

        accounts.clear()
        accounts.addAll(merged.accounts)
        store.save(accounts)
        store.saveTombstones(merged.tombstones)

        val payload = buildPayload(merged.accounts, merged.tombstones).toString(2)
        val fileUri = existingFile ?: createSyncFile(context, treeUri)
        // "wt" truncates before writing so no stale tail remains.
        resolver.openOutputStream(fileUri, "wt")?.use { out ->
            out.write(payload.toByteArray(Charsets.UTF_8))
        } ?: throw IllegalStateException("Could not write $SYNC_FILENAME in the sync folder.")

        store.lastSyncAt = System.currentTimeMillis()
        return merged.removedIds
    }

    /** Persist read/write permission for the picked folder across restarts. */
    fun rememberFolder(context: Context, store: AccountStore, treeUri: Uri) {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        context.contentResolver.takePersistableUriPermission(treeUri, flags)
        store.syncFolderUri = treeUri.toString()
    }

    private fun treeDocumentUri(treeUri: Uri): Uri =
        DocumentsContract.buildDocumentUriUsingTree(
            treeUri,
            DocumentsContract.getTreeDocumentId(treeUri)
        )

    private fun findSyncFile(context: Context, treeUri: Uri): Uri? {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(
            treeUri,
            DocumentsContract.getTreeDocumentId(treeUri)
        )
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME
        )
        context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
            val idIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            while (cursor.moveToNext()) {
                if (cursor.getString(nameIndex) == SYNC_FILENAME) {
                    return DocumentsContract.buildDocumentUriUsingTree(
                        treeUri,
                        cursor.getString(idIndex)
                    )
                }
            }
        }
        return null
    }

    private fun createSyncFile(context: Context, treeUri: Uri): Uri =
        DocumentsContract.createDocument(
            context.contentResolver,
            treeDocumentUri(treeUri),
            "application/json",
            SYNC_FILENAME
        ) ?: throw IllegalStateException("Could not create $SYNC_FILENAME in the sync folder.")
}
