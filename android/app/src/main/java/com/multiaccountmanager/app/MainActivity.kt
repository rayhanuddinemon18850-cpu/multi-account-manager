package com.multiaccountmanager.app

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.app.AlertDialog
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.util.Base64
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale

/**
 * Multi Account Manager (Android) — a multi-login browser.
 *
 * Each account opens a GeckoSession whose GeckoSessionSettings.contextId is
 * the account id. Per Mozilla's GeckoView API, a contextId partitions the
 * cookie jar and isolates browser storage (cookies, localStorage) between
 * sessions; only sessions sharing the same contextId share storage. That is
 * what keeps every account logged in independently — Android WebView has no
 * equivalent per-account isolation, which is why this app uses GeckoView.
 *
 * No passwords are stored by the app; sign-in happens on each service's own
 * page inside that account's session.
 *
 * Customization (theme/accent/sort/density/font size/show email) is stored
 * locally only; account color/icon/pinned/working and the manual usage tracker
 * (usagePercent/resetAt/usageNote and extraUsagePercent/extraUsageNote)
 * sync with the account list.
 */
class MainActivity : Activity() {

    private lateinit var store: AccountStore
    private lateinit var firebase: FirebaseSync
    private var accounts: MutableList<Account> = mutableListOf()
    private lateinit var settings: AppSettings

    private var runtime: GeckoRuntime? = null
    // account id -> open session (kept alive so switching is instant)
    private val sessions = mutableMapOf<String, GeckoSession>()
    private var currentAccount: Account? = null
    private var canGoBack = false
    private var canGoForward = false

    private lateinit var rootLayout: FrameLayout
    private lateinit var listScreen: LinearLayout
    private lateinit var browserScreen: LinearLayout
    private lateinit var accountListView: ListView
    private lateinit var searchInput: EditText
    private lateinit var geckoView: GeckoView
    private lateinit var urlLabel: TextView
    private lateinit var backButton: Button
    private lateinit var forwardButton: Button
    private lateinit var firebaseStatusLabel: TextView
    private lateinit var firebaseLoginButton: Button
    private lateinit var firebaseSyncButton: Button
    private lateinit var firebaseLogoutButton: Button
    private lateinit var firebaseVerifyButton: Button
    private lateinit var firebaseCheckVerifyButton: Button
    private var activeSince: Long = 0L // usage-time tracking (local only)
    private var serviceFilter: String = "all" // service filter chip
    private lateinit var chipRow: LinearLayout
    private lateinit var emptyView: LinearLayout
    private lateinit var emptyTitle: TextView
    private lateinit var emptyText: TextView
    private lateinit var subtitleLabel: TextView

    // Palette, recomputed from settings in applyPalette().
    private var bg = Color.parseColor("#0F172A")
    private var panel = Color.parseColor("#16213A")
    private var border = Color.parseColor("#2A3A5F")
    private var textColor = Color.parseColor("#E8EEFC")
    private var muted = Color.parseColor("#93A4C4")
    private var accent = Color.parseColor("#7C5CFF")

    // One list row: either a group header or an account. kind is
    // "ready" (working + reset arrived), "waiting" (working, reset
    // still ahead) or "" (normal pinned/group section).
    private sealed class Row {
        data class Header(val title: String, val count: Int, val kind: String = "") : Row()
        data class Item(val account: Account, val kind: String = "") : Row()
    }

    // Moves accounts into Ready to continue when their reset time
    // arrives while the list is on screen.
    private val readyHandler = Handler(Looper.getMainLooper())
    private val readyRefresh = object : Runnable {
        override fun run() {
            if (::listScreen.isInitialized && listScreen.visibility == View.VISIBLE) {
                checkResetNotifications()
                refreshList()
            }
            readyHandler.postDelayed(this, 60_000)
        }
    }
    private var rows: List<Row> = emptyList()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = AccountStore(this)
        firebase = FirebaseSync(this)
        accounts = store.load()
        settings = store.loadSettings()
        applyPalette()

        rootLayout = FrameLayout(this)
        buildScreens()
        setContentView(rootLayout)
        refreshList()
        readyHandler.postDelayed(readyRefresh, 60_000)
        runSync(showResult = false) // pull latest account list on start
    }

    private fun applyPalette() {
        val systemDark = (resources.configuration.uiMode and
            Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val dark = when (settings.theme) {
            "dark" -> true
            "light" -> false
            else -> systemDark
        }
        if (dark) {
            bg = Color.parseColor("#0F172A")
            panel = Color.parseColor("#16213A")
            border = Color.parseColor("#2A3A5F")
            textColor = Color.parseColor("#E8EEFC")
            muted = Color.parseColor("#93A4C4")
        } else {
            bg = Color.parseColor("#EEF1F7")
            panel = Color.parseColor("#FFFFFF")
            border = Color.parseColor("#C9D3E6")
            textColor = Color.parseColor("#16213A")
            muted = Color.parseColor("#5B6B8C")
        }
        accent = try {
            Color.parseColor(settings.accent)
        } catch (e: Exception) {
            Color.parseColor("#7C5CFF")
        }
    }

    /** (Re)build both screens with the current palette/settings. Open
     *  Gecko sessions are kept and re-attached, so changing a setting
     *  never logs anyone out. */
    private fun buildScreens() {
        val searchText = if (::searchInput.isInitialized) searchInput.text.toString() else ""
        val wasBrowsing = ::browserScreen.isInitialized &&
            browserScreen.visibility == View.VISIBLE

        rootLayout.removeAllViews()
        rootLayout.setBackgroundColor(bg)
        listScreen = buildListScreen()
        browserScreen = buildBrowserScreen()
        if (searchText.isNotEmpty()) searchInput.setText(searchText)
        browserScreen.visibility = if (wasBrowsing) View.VISIBLE else View.GONE
        listScreen.visibility = if (wasBrowsing) View.GONE else View.VISIBLE
        rootLayout.addView(listScreen, matchParent())
        rootLayout.addView(browserScreen, matchParent())
        currentAccount?.let { account ->
            sessions[account.id]?.let { session ->
                geckoView.setSession(session)
                urlLabel.text = account.startUrl
            }
        }
    }

    private var pendingAvatarCallback: ((String) -> Unit)? = null
    private fun decodeAvatar(avatar: String): Bitmap? {
        if (!avatar.startsWith("data:image/")) return null
        return try {
            val bytes = Base64.decode(avatar.substringAfter(","), Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        } catch (e: Exception) { null }
    }
    @Deprecated("legacy result API, no AndroidX activity dependency")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if ((requestCode == 4712 || requestCode == 4713) && resultCode == RESULT_OK) {
            val uri = data?.data ?: return
            try {
                if (requestCode == 4712) {
                    val payload = AccountListSync.buildPayload(accounts, store.loadTombstones(), settings)
                        .put("kind", "multi-account-manager-backup").put("backupVersion", 1)
                    contentResolver.openOutputStream(uri)?.use {
                        it.write(payload.toString(2).toByteArray()) }
                    toast("Backup saved: " + accounts.size + " accounts.")
                } else {
                    val raw = contentResolver.openInputStream(uri)?.bufferedReader()?.readText()
                        ?: throw Exception("Could not read that file.")
                    val root = JSONObject(raw)
                    if (!root.has("accounts")) throw Exception("Not a Multi Account Manager backup.")
                    val (remote, remoteTombs) = AccountListSync.parsePayload(raw)
                    val merged = AccountListSync.merge(accounts, store.loadTombstones(), remote, remoteTombs)
                    accounts = merged.accounts
                    store.save(accounts); store.saveTombstones(merged.tombstones)
                    AccountListSync.parseMeta(raw)?.let { meta ->
                        if (meta.metaUpdatedAt > settings.metaUpdatedAt) {
                            settings = settings.copy(categories = meta.categories,
                                hiddenServices = meta.hiddenServices,
                                hiddenCategories = meta.hiddenCategories,
                                accountOrder = meta.accountOrder,
                                customPresets = meta.customPresets,
                                metaUpdatedAt = meta.metaUpdatedAt)
                            store.saveSettings(settings)
                        }
                    }
                    refreshList(); runFirebaseSync(false)
                    toast("Imported: " + accounts.size + " accounts now. Sign in again on this device.")
                }
            } catch (e: Exception) { toast(e.message ?: "Backup failed.") }
            return
        }
        if (requestCode != 4711 || resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        try {
            val input = contentResolver.openInputStream(uri) ?: return
            val original = BitmapFactory.decodeStream(input)
            input.close()
            if (original == null) return
            val side = minOf(original.width, original.height)
            val cropped = Bitmap.createBitmap(original,
                (original.width - side) / 2, (original.height - side) / 2, side, side)
            val small = Bitmap.createScaledBitmap(cropped, 96, 96, true)
            val out = java.io.ByteArrayOutputStream()
            small.compress(Bitmap.CompressFormat.JPEG, 82, out)
            val encoded = "data:image/jpeg;base64," +
                Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            pendingAvatarCallback?.invoke(encoded)
        } catch (e: Exception) { toast("Could not read that image.") }
        pendingAvatarCallback = null
    }

    private val resetNotified = mutableSetOf<String>()
    private fun checkResetNotifications() {
        val now = System.currentTimeMillis()
        for (a in accounts) {
            if (!a.working || a.resetAt <= 0 || a.resetAt > now) continue
            val key = a.id + "|" + a.resetAt
            if (!resetNotified.add(key)) continue
            try {
                val nm = getSystemService(NotificationManager::class.java)
                nm.createNotificationChannel(NotificationChannel(
                    "reset", "Limit reset", NotificationManager.IMPORTANCE_DEFAULT))
                nm.notify(key.hashCode(), Notification.Builder(this, "reset")
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle("Limit reset — " + a.name)
                    .setContentText("This account is ready to continue.")
                    .setAutoCancel(true).build())
            } catch (e: Exception) { /* notifications off: ignore */ }
        }
    }
    private fun showStatusOverview() {
        val now = System.currentTimeMillis()
        val fmt = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT)
        val lines = accounts.map { a ->
            val status = when {
                a.working && a.resetAt in 1..now -> "▶ Ready"
                a.working -> "● Working" + if (a.resetAt > 0)
                    " · reset " + fmt.format(java.util.Date(a.resetAt)) else ""
                else -> "○ Idle"
            }
            a.name + " — " + status +
                (a.usagePercent?.let { " · $it%" } ?: "") +
                if (a.group.isNotEmpty()) " · " + a.group else ""
        }
        AlertDialog.Builder(this)
            .setTitle("Status overview (${accounts.size} accounts)")
            .setMessage(if (lines.isEmpty()) "No accounts yet" else lines.joinToString("\n"))
            .setPositiveButton("OK", null).show()
    }
    private fun moveAccount(account: Account, delta: Int) {
        val ids = accounts.map { it.id }
        val order = (settings.accountOrder.filter { it in ids } +
            ids.filter { it !in settings.accountOrder }).toMutableList()
        val i = order.indexOf(account.id)
        val j = (i + delta).coerceIn(0, order.size - 1)
        if (i < 0 || i == j) return
        order.removeAt(i); order.add(j, account.id)
        settings = settings.copy(sort = "manual").sanitized()
        store.saveSettings(settings)
        saveMeta { it.copy(accountOrder = order) }
    }

    // ---- presets / categories / meta (1.1.6) ----
    private fun allPresets(): List<Preset> = Presets.all + settings.customPresets.map {
        Preset(it.id, it.name, it.url,
            try { Color.parseColor(it.color) } catch (e: Exception) { Color.parseColor("#64748B") })
    }
    private fun visiblePresets(): List<Preset> =
        allPresets().filter { it.id !in settings.hiddenServices }
    private fun presetById(id: String): Preset =
        allPresets().firstOrNull { it.id == id } ?: Presets.byId(id)
    private fun allCategories(): List<String> =
        (settings.categories + accounts.map { it.group.trim() })
            .filter { it.isNotEmpty() }.distinct().sortedBy { it.lowercase() }
    private fun saveMeta(transform: (AppSettings) -> AppSettings) {
        settings = transform(settings).copy(metaUpdatedAt = System.currentTimeMillis()).sanitized()
        store.saveSettings(settings)
        refreshList()
        runSync(showResult = false)
    }
    private fun promptText(title: String, hint: String, initial: String, onOk: (String) -> Unit) {
        val input = EditText(this).apply { this.hint = hint; setText(initial) }
        AlertDialog.Builder(this).setTitle(title).setView(input)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save") { _, _ -> onOk(input.text.toString().trim()) }
            .show()
    }
    private fun categoryActions(category: String) {
        AlertDialog.Builder(this).setTitle(category)
            .setItems(arrayOf("Rename category", "Hide category",
                "Delete category (accounts stay)")) { _, which ->
                when (which) {
                    0 -> promptText("Rename category", "New name", category) { name ->
                        if (name.isNotEmpty() && name != category) {
                            accounts.forEach {
                                if (it.group.trim() == category) {
                                    it.group = name
                                    it.updatedAt = System.currentTimeMillis()
                                }
                            }
                            store.save(accounts)
                            saveMeta { it.copy(
                                categories = (it.categories.map { c ->
                                    if (c == category) name else c } + name).distinct(),
                                hiddenCategories = it.hiddenCategories.map { c ->
                                    if (c == category) name else c }) }
                        }
                    }
                    1 -> saveMeta { it.copy(hiddenCategories =
                        (it.hiddenCategories + category).distinct()) }
                    2 -> {
                        accounts.forEach {
                            if (it.group.trim() == category) {
                                it.group = ""; it.updatedAt = System.currentTimeMillis()
                            }
                        }
                        store.save(accounts)
                        saveMeta { it.copy(
                            categories = it.categories.filter { c -> c != category },
                            hiddenCategories = it.hiddenCategories.filter { c -> c != category }) }
                    }
                }
            }.show()
    }

    private fun applySettings(newSettings: AppSettings) {
        settings = newSettings.sanitized()
        store.saveSettings(settings)
        applyPalette()
        buildScreens()
        refreshList()
    }

    // ---------------------------------------------------------------- list UI

    private fun buildListScreen(): LinearLayout {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(20), dp(18), dp(28))
            setBackgroundColor(bg)
            // Keep footer above phone back/menu navigation bar (mockup2).
            setOnApplyWindowInsetsListener { v, insets ->
                @Suppress("DEPRECATION")
                v.setPadding(dp(18), dp(20), dp(18), dp(16) + insets.systemWindowInsetBottom)
                insets
            }
        }
        val titleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        titleRow.addView(ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher)
            contentDescription = "App icon"
        }, LinearLayout.LayoutParams(dp(46), dp(46)).apply { rightMargin = dp(12) })
        val titleCol = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        titleCol.addView(TextView(this).apply {
            text = "Multi Account Manager"
            textSize = (settings.fontSize + 6).toFloat()
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(textColor)
            maxLines = 1
        })
        subtitleLabel = TextView(this).apply {
            textSize = (settings.fontSize - 3).toFloat()
            setTextColor(muted)
        }
        titleCol.addView(subtitleLabel)
        titleRow.addView(titleCol, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        titleRow.addView(Button(this).apply {
            text = "⚙"
            setTextColor(textColor)
            background = rounded(panel, border)
            setOnClickListener { showSettingsDialog() }
        })
        layout.addView(titleRow)
        layout.addView(TextView(this).apply {
            text = "Each account keeps its own logged-in session. Tap to open, Work to mark in-use, long-press for pin / edit / log out / delete."
            textSize = (settings.fontSize - 2).toFloat()
            setTextColor(muted)
            setPadding(0, dp(4), 0, dp(14))
        })

        searchInput = EditText(this).apply {
            hint = "Search accounts..."
            setTextColor(textColor)
            setHintTextColor(muted)
            background = rounded(panel, border)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            addTextChangedListener(object : TextWatcher {
                override fun afterTextChanged(s: Editable?) = refreshList()
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            })
        }
        layout.addView(searchInput, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(12) })

        chipRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, 0, dp(4))
        }
        layout.addView(HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(chipRow)
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(8) })

        accountListView = ListView(this).apply {
            divider = null
            dividerHeight = if (settings.density == "compact") dp(4) else dp(8)
            setOnItemClickListener { _, _, position, _ ->
                (rows.getOrNull(position) as? Row.Item)?.let { openAccount(it.account) }
            }
            setOnItemLongClickListener { _, _, position, _ ->
                (rows.getOrNull(position) as? Row.Item)?.let { showAccountMenu(it.account) }
                true
            }
        }
        emptyView = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(24), dp(24), dp(24))
            background = rounded(panel, border, radiusDp = 16)
            visibility = View.GONE
        }
        emptyView.addView(ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher)
            alpha = 0.9f
        }, LinearLayout.LayoutParams(dp(72), dp(72)).apply { bottomMargin = dp(14) })
        emptyTitle = TextView(this).apply {
            textSize = (settings.fontSize + 3).toFloat()
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(textColor)
            gravity = Gravity.CENTER
        }
        emptyView.addView(emptyTitle)
        emptyText = TextView(this).apply {
            textSize = (settings.fontSize - 2).toFloat()
            setTextColor(muted)
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, dp(16))
        }
        emptyView.addView(emptyText)
        emptyView.addView(Button(this).apply {
            text = "+  Add account"
            setTextColor(Color.WHITE)
            background = rounded(accent, accent, radiusDp = 999)
            setPadding(dp(22), dp(10), dp(22), dp(10))
            setOnClickListener { showAccountDialog(null) }
        })
        val listFrame = FrameLayout(this)
        listFrame.addView(accountListView, matchParent())
        listFrame.addView(emptyView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        ))
        layout.addView(listFrame, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ))

        // Minimal footer: one sync line + one icon row (like PC).
        fun textLink(label: String, action: () -> Unit) = Button(this).apply {
            text = label
            textSize = (settings.fontSize - 3).toFloat()
            setTextColor(accent)
            background = null
            setPadding(dp(6), dp(2), dp(6), dp(2))
            minWidth = 0; minimumWidth = 0
            setOnClickListener { action() }
        }
        val syncLine = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), dp(6), dp(4), 0)
        }
        syncLine.addView(TextView(this).apply {
            text = "☁ "
            textSize = (settings.fontSize - 1).toFloat()
            setTextColor(accent)
        })
        firebaseStatusLabel = TextView(this).apply {
            textSize = (settings.fontSize - 3).toFloat()
            setTextColor(muted)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        syncLine.addView(firebaseStatusLabel, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        firebaseLoginButton = textLink("Log in") { showFirebaseDialog() }
        syncLine.addView(firebaseLoginButton)
        firebaseSyncButton = textLink("↻") { runFirebaseSync(showResult = true) }
        syncLine.addView(firebaseSyncButton)
        firebaseLogoutButton = textLink("Log out") { confirmFirebaseLogout() }
        syncLine.addView(firebaseLogoutButton)
        layout.addView(syncLine)
        val verifyRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(4), 0, dp(4), 0)
        }
        firebaseVerifyButton = textLink("Resend verification") { resendVerification() }
        verifyRow.addView(firebaseVerifyButton)
        firebaseCheckVerifyButton = textLink("Check verification") { checkVerification() }
        verifyRow.addView(firebaseCheckVerifyButton)
        layout.addView(verifyRow)
        layout.addView(TextView(this).apply {
            text = "No verification email? Check your Spam folder."
            textSize = 11f; setTextColor(muted)
            visibility = if (firebase.loggedIn && !firebase.emailVerified)
                View.VISIBLE else View.GONE
        })
        val bottomRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(4), 0, 0)
        }
        fun footerIcon(icon: String, label: String, action: () -> Unit) =
            Button(this).apply {
                text = "$icon\n$label"
                textSize = (settings.fontSize - 4).toFloat()
                setTextColor(muted)
                background = null
                setPadding(0, dp(4), 0, dp(2))
                setOnClickListener { action() }
            }
        bottomRow.addView(footerIcon("📊", "Status") { showStatusOverview() },
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bottomRow.addView(footerIcon("⏰", "Resets") { showLimitResets() },
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bottomRow.addView(footerIcon("⚙", "Settings") { showSettingsDialog() },
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bottomRow.addView(footerIcon("⬆", "Updates") { checkForUpdates() },
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        layout.addView(Button(this).apply {
            text = "+  Add account"
            textSize = settings.fontSize.toFloat()
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.WHITE)
            background = rounded(accent, accent, radiusDp = 999)
            setPadding(dp(20), dp(8), dp(20), dp(8))
            setOnClickListener { showAccountDialog(null) }
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(6) })
        layout.addView(Button(this).apply {
            text = "+  Category"
            setTextColor(textColor)
            background = rounded(panel, border, radiusDp = 999)
            setPadding(dp(20), dp(6), dp(20), dp(6))
            setOnClickListener {
                promptText("Add category", "Category name", "") { name ->
                    if (name.isNotEmpty()) saveMeta { it.copy(
                        categories = (it.categories + name).distinct(),
                        hiddenCategories = it.hiddenCategories.filter { c -> c != name }) }
                }
            }
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(6) })

        layout.addView(bottomRow)
        return layout
    }

    /** Service filter chips: All + each service that has accounts. */
    private fun rebuildChips() {
        if (!::chipRow.isInitialized) return
        chipRow.removeAllViews()
        val services = visiblePresets().filter { preset ->
            accounts.any { it.service == preset.id }
        }
        if (serviceFilter != "all" && services.none { it.id == serviceFilter }) {
            serviceFilter = "all"
        }
        fun chip(id: String, label: String, count: Int, color: Int) {
            val selected = serviceFilter == id
            chipRow.addView(Button(this).apply {
                text = "$label ($count)"
                textSize = (settings.fontSize - 3).toFloat()
                if (selected) setTypeface(typeface, Typeface.BOLD)
                setTextColor(if (selected) Color.WHITE else textColor)
                background = rounded(
                    if (selected) color else panel,
                    if (selected) color else border,
                    radiusDp = 999
                )
                setPadding(dp(14), dp(5), dp(14), dp(5))
                minWidth = 0
                minimumWidth = 0
                setOnClickListener {
                    serviceFilter = id
                    refreshList()
                }
            }, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { rightMargin = dp(8) })
        }
        chip("all", "All", accounts.size, accent)
        services.forEach { preset ->
            chip(preset.id, preset.name, accounts.count { it.service == preset.id }, preset.color)
        }
    }

    private fun visibleAccounts(): List<Account> {
        val byService = if (serviceFilter == "all") accounts
            else accounts.filter { it.service == serviceFilter }
        val query = searchInput.text.toString().trim().lowercase()
        if (query.isEmpty()) return byService
        return byService.filter {
            listOf(it.name, it.emailLabel, it.group, it.usageNote, it.extraUsageNote,
                if (it.extraUsagePercent != null) "extra referral" else "",
                if (it.working) "working" else "", presetById(it.service).name)
                .joinToString(" ").lowercase().contains(query)
        }
    }

    // ------------------------------------------------------- usage tracker

    private fun usageColor(percent: Int): Int = when {
        percent >= 90 -> Color.parseColor("#DC2626") // red
        percent >= 70 -> Color.parseColor("#D97706") // orange
        else -> Color.parseColor("#16A34A") // green
    }

    /**
     * Working set: accounts in use now. Only working accounts enter
     * Ready to continue (reset time arrived -> tap to open/continue);
     * working accounts still waiting sit in the Working section with
     * the countdown. Non-working accounts stay in their pinned/group
     * sections, dimmed while a working set exists.
     */
    private fun isReady(account: Account): Boolean =
        account.working && account.resetAt > 0 &&
            account.resetAt <= System.currentTimeMillis()

    private fun isWaiting(account: Account): Boolean =
        account.working && !isReady(account)

    private fun resetCountdown(resetAt: Long): String {
        if (resetAt <= 0) return ""
        val diff = resetAt - System.currentTimeMillis()
        if (diff <= 0) return "reset passed"
        val minutes = diff / 60000
        val days = minutes / 1440
        val hours = (minutes % 1440) / 60
        val mins = minutes % 60
        return when {
            days > 0 -> "resets in ${days}d ${hours}h"
            hours > 0 -> "resets in ${hours}h ${mins}m"
            else -> "resets in ${maxOf(1L, mins)}m"
        }
    }

    // "Reset 11:30 PM · in 2h 15m" — clock time + countdown under the name.
    private fun resetLine(resetAt: Long): String {
        if (resetAt <= 0) return ""
        val clock = SimpleDateFormat("h:mm a", Locale.getDefault())
            .format(java.util.Date(resetAt))
        val diff = resetAt - System.currentTimeMillis()
        if (diff <= 0) return "Reset done · $clock"
        val minutes = diff / 60000
        val days = minutes / 1440
        val hours = (minutes % 1440) / 60
        val mins = minutes % 60
        val left = when {
            days > 0 -> "${days}d ${hours}h"
            hours > 0 -> "${hours}h ${mins}m"
            else -> "${maxOf(1L, mins)}m"
        }
        val sameDay = SimpleDateFormat("yyyyMMdd", Locale.getDefault())
            .format(java.util.Date(resetAt)) ==
            SimpleDateFormat("yyyyMMdd", Locale.getDefault())
                .format(java.util.Date())
        val day = if (sameDay) "" else SimpleDateFormat("EEE ", Locale.getDefault())
            .format(java.util.Date(resetAt))
        return "Reset $day$clock · in $left"
    }

    private fun compareAccounts(a: Account, b: Account): Int =
        if (settings.sort == "manual") {
            val ai = settings.accountOrder.indexOf(a.id)
            val bi = settings.accountOrder.indexOf(b.id)
            when {
                ai >= 0 && bi >= 0 -> ai.compareTo(bi)
                ai >= 0 -> -1
                bi >= 0 -> 1
                else -> a.name.lowercase().compareTo(b.name.lowercase())
            }
        } else if (settings.sort == "reset") {
            val aHas = a.resetAt > 0
            val bHas = b.resetAt > 0
            when {
                aHas && bHas && a.resetAt != b.resetAt -> a.resetAt.compareTo(b.resetAt)
                aHas != bHas -> if (aHas) -1 else 1 // no reset time goes last
                else -> a.name.lowercase().compareTo(b.name.lowercase())
            }
        } else if (settings.sort == "usage") {
            val aPct = a.usagePercent
            val bPct = b.usagePercent
            when {
                aPct != null && bPct != null && aPct != bPct -> aPct.compareTo(bPct)
                (aPct != null) != (bPct != null) -> if (aPct != null) -1 else 1
                else -> a.name.lowercase().compareTo(b.name.lowercase())
            }
        } else if (settings.sort == "recent") {
            val byRecent = b.lastUsedAt.compareTo(a.lastUsedAt)
            if (byRecent != 0) byRecent
            else {
                val byUpdated = b.updatedAt.compareTo(a.updatedAt)
                if (byUpdated != 0) byUpdated else a.name.lowercase().compareTo(b.name.lowercase())
            }
        } else {
            a.name.lowercase().compareTo(b.name.lowercase())
        }

    /**
     * Ready to continue first (working + reset arrived), then Working
     * (working, waiting for reset, soonest reset first), then pinned,
     * then one section per group (ungrouped last). Working accounts
     * leave their normal section; non-working never enter Ready.
     */
    private fun buildRows(visible: List<Account>): List<Row> {
        val result = mutableListOf<Row>()
        val ready: List<Account> = (if (settings.readyFirst) visible.filter { isReady(it) } else emptyList<Account>())
            .sortedWith(compareBy<Account> { it.resetAt }.thenBy { it.name.lowercase() })
        if (ready.isNotEmpty()) {
            result.add(Row.Header("▶ Ready to continue", ready.size, kind = "ready"))
            ready.forEach { result.add(Row.Item(it, kind = "ready")) }
        }
        val waiting = visible.filter { isWaiting(it) }.sortedWith { a, b ->
            val aHas = a.resetAt > 0
            val bHas = b.resetAt > 0
            when {
                aHas && bHas && a.resetAt != b.resetAt -> a.resetAt.compareTo(b.resetAt)
                aHas != bHas -> if (aHas) -1 else 1 // no reset time goes last
                else -> a.name.lowercase().compareTo(b.name.lowercase())
            }
        }
        if (waiting.isNotEmpty()) {
            result.add(Row.Header("⏳ Working — waiting for reset", waiting.size, kind = "waiting"))
            waiting.forEach { result.add(Row.Item(it, kind = "waiting")) }
        }
        val pinned = visible.filter { it.pinned && !it.working }
            .sortedWith { a, b -> compareAccounts(a, b) }
        if (pinned.isNotEmpty()) {
            result.add(Row.Header("★ Pinned", pinned.size))
            pinned.forEach { result.add(Row.Item(it)) }
        }
        val byGroup = visible.filter { !it.pinned && !it.working }
            .groupBy { it.group.trim() }.toMutableMap()
        for (cat in allCategories()) {
            if (cat !in byGroup && cat !in settings.hiddenCategories) {
                byGroup[cat] = emptyList()
            }
        }
        settings.hiddenCategories.forEach { byGroup.remove(it) }
        val groupNames = byGroup.keys.sortedWith(
            compareBy<String> { it.isEmpty() }.thenBy { it.lowercase() }
        )
        for (group in groupNames) {
            val members = byGroup.getValue(group)
                .sortedWith { a, b -> compareAccounts(a, b) }
            result.add(Row.Header(group.ifEmpty { "Ungrouped" }, members.size, kind = "group:$group"))
            members.forEach { result.add(Row.Item(it)) }
        }
        return result
    }

    private fun refreshList() {
        if (!::accountListView.isInitialized) return
        if (::firebaseStatusLabel.isInitialized) {
            firebaseLoginButton.visibility =
                if (firebase.configured && !firebase.loggedIn) View.VISIBLE else View.GONE
            firebaseSyncButton.visibility =
                if (firebase.loggedIn) View.VISIBLE else View.GONE
            firebaseLogoutButton.visibility =
                if (firebase.loggedIn) View.VISIBLE else View.GONE
            firebaseVerifyButton.visibility =
                if (firebase.loggedIn && !firebase.emailVerified) View.VISIBLE else View.GONE
            firebaseCheckVerifyButton.visibility =
                if (firebase.loggedIn && !firebase.emailVerified) View.VISIBLE else View.GONE
            firebaseStatusLabel.text = when {
                !firebase.configured -> "Local only"
                firebase.lastError.isNotEmpty() -> "Sync error"
                firebase.loggedIn -> {
                    val last = firebase.lastSyncAt
                    firebase.email +
                        (if (firebase.emailVerified) " ✓" else " · not verified") +
                        if (last > 0) " · " + java.text.DateFormat
                            .getTimeInstance(java.text.DateFormat.SHORT)
                            .format(java.util.Date(last))
                        else ""
                }
                else -> "Not synced"
            }
        }
        if (::subtitleLabel.isInitialized) {
            val working = accounts.count { it.working }
            subtitleLabel.text = when {
                accounts.isEmpty() -> "No accounts yet"
                working > 0 -> "${accounts.size} accounts · $working working"
                else -> "${accounts.size} accounts"
            }
        }
        rebuildChips()
        rows = buildRows(visibleAccounts())
        if (::emptyView.isInitialized) {
            val empty = rows.isEmpty()
            emptyView.visibility = if (empty) View.VISIBLE else View.GONE
            accountListView.visibility = if (empty) View.GONE else View.VISIBLE
            if (empty) {
                if (accounts.isEmpty()) {
                    emptyTitle.text = "No accounts yet"
                    emptyText.text = "Add your first account and sign in once — " +
                        "it stays logged in, separate from every other account."
                } else {
                    emptyTitle.text = "Nothing matches"
                    emptyText.text = "Try a different search or service filter."
                }
            }
        }
        val compact = settings.density == "compact"
        accountListView.adapter = object : ArrayAdapter<Row>(this, 0, rows) {
            override fun isEnabled(position: Int): Boolean = rows[position] is Row.Item

            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                return when (val row = rows[position]) {
                    is Row.Header -> TextView(this@MainActivity).apply {
                        text = "${row.title}   ${row.count}" +
                            if (row.kind.startsWith("group:") && row.kind != "group:") "   ✎" else ""
                        if (row.kind.startsWith("group:") && row.kind != "group:") {
                            setOnClickListener { categoryActions(row.kind.removePrefix("group:")) }
                        }
                        textSize = (settings.fontSize - 3).toFloat()
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(when (row.kind) {
                            "ready" -> Color.parseColor("#16A34A")
                            "waiting" -> Color.parseColor("#3B82F6")
                            else -> muted
                        })
                        setPadding(dp(4), dp(if (compact) 8 else 14), dp(4), dp(4))
                    }
                    is Row.Item -> accountRow(row.account, compact, row.kind)
                }
            }
        }
    }

    /** Segmented bar: 20 ticks, filled = percent (5% each). */
    private fun segmentedBar(percent: Int, compact: Boolean, small: Boolean): LinearLayout {
        val filled = Math.round(20 * percent / 100f)
        val barColor = usageColor(percent)
        val segments = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(if (small) 3 else if (compact) 5 else 7), 0, 0)
        }
        val tickHeight = when {
            small && compact -> 5
            small -> 6
            compact -> 6
            else -> 8
        }
        for (i in 0 until 20) {
            segments.addView(View(this).apply {
                background = GradientDrawable().apply {
                    cornerRadius = dp(3).toFloat()
                    setColor(if (i < filled) barColor else border)
                }
                if (i >= filled) alpha = 0.55f
            }, LinearLayout.LayoutParams(0, dp(tickHeight), 1f).apply {
                if (i < 19) rightMargin = dp(3)
            })
        }
        return segments
    }

    /** Thin continuous bar for the compact dual (Free + Referral) tracker. */
    private fun thinBar(percent: Int, compact: Boolean, referral: Boolean): LinearLayout {
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            background = GradientDrawable().apply {
                cornerRadius = dp(999).toFloat()
                setColor(border)
            }
            contentDescription = (if (referral) "Referral " else "Free ") + "$percent% used"
        }
        bar.addView(View(this).apply {
            background = GradientDrawable().apply {
                cornerRadius = dp(999).toFloat()
                setColor(if (referral) Color.parseColor("#7C3AED") else usageColor(percent))
            }
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, percent.toFloat()))
        bar.addView(View(this), LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.MATCH_PARENT, (100 - percent).toFloat()))
        bar.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(if (compact) 5 else 6)
        ).apply { topMargin = dp(if (compact) 3 else 4) }
        return bar
    }

    private fun accountRow(account: Account, compact: Boolean, kind: String = ""): View {
        val ready = kind == "ready"
        val waiting = kind == "waiting"
        val dimmed = !account.working && accounts.any { it.working }
        val preset = presetById(account.service)
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = rounded(
                panel,
                when {
                    ready -> Color.parseColor("#16A34A")
                    waiting -> Color.parseColor("#93C5FD")
                    else -> border
                },
                radiusDp = 14
            )
            if (dimmed) alpha = 0.55f
            val pad = if (compact) 8 else 14
            setPadding(dp(pad), dp(if (compact) 7 else 12), dp(pad), dp(if (compact) 7 else 12))
        }
        val dotColor = try {
            if (account.color.isNotEmpty()) Color.parseColor(account.color) else preset.color
        } catch (e: Exception) {
            preset.color
        }
        val dotSize = if (compact) 32 else 42
        val avatarParams = LinearLayout.LayoutParams(dp(dotSize), dp(dotSize))
            .apply { rightMargin = dp(12) }
        val avatarBitmap = decodeAvatar(account.avatar)
        if (avatarBitmap != null) {
            row.addView(ImageView(this).apply {
                setImageBitmap(avatarBitmap)
                scaleType = ImageView.ScaleType.CENTER_CROP
                contentDescription = "Change avatar"
                setOnClickListener { showAccountDialog(account) }
            }, avatarParams)
        } else {
            row.addView(TextView(this).apply {
                text = account.avatar.ifEmpty { account.icon.ifEmpty { initials(account.name) } }
                gravity = Gravity.CENTER
                setTextColor(Color.WHITE)
                setTypeface(typeface, Typeface.BOLD)
                background = GradientDrawable(
                    GradientDrawable.Orientation.TL_BR,
                    intArrayOf(dotColor, accent)
                ).apply { shape = GradientDrawable.OVAL }
                contentDescription = "Change avatar"
                setOnClickListener { showAccountDialog(account) }
            }, avatarParams)
        }

        val meta = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        // Name row: name left, Ready badge + percent right (mockup style).
        val nameRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        nameRow.addView(TextView(this).apply {
            text = if (account.pinned) "★ ${account.name}" else account.name
            textSize = (settings.fontSize + 1).toFloat()
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(textColor)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (ready) {
            nameRow.addView(TextView(this).apply {
                text = "Ready"
                textSize = (settings.fontSize - 4).toFloat()
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.WHITE)
                gravity = Gravity.CENTER
                setPadding(dp(8), dp(3), dp(8), dp(3))
                background = GradientDrawable().apply {
                    cornerRadius = dp(999).toFloat()
                    setColor(Color.parseColor("#16A34A"))
                }
            }, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { leftMargin = dp(7) })
        }
        if (account.working) {
            // Only accounts actually working get this badge (pulsing dot).
            nameRow.addView(TextView(this).apply {
                text = "● Working"
                textSize = (settings.fontSize - 4).toFloat()
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.parseColor("#15803D"))
                gravity = Gravity.CENTER
                setPadding(dp(8), dp(3), dp(8), dp(3))
                background = GradientDrawable().apply {
                    cornerRadius = dp(999).toFloat()
                    setColor(Color.parseColor("#DCFCE7"))
                }
                startAnimation(android.view.animation.AlphaAnimation(1f, 0.45f).apply {
                    duration = 700
                    repeatMode = android.view.animation.Animation.REVERSE
                    repeatCount = android.view.animation.Animation.INFINITE
                })
            }, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { leftMargin = dp(7) })
        }
        val percent = account.usagePercent
        val extraPercent = account.extraUsagePercent
        val dualUsage = percent != null && extraPercent != null
        if (percent != null && !dualUsage) {
            nameRow.addView(TextView(this).apply {
                text = "$percent%"
                textSize = (settings.fontSize + 1).toFloat()
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(usageColor(percent))
            }, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { leftMargin = dp(7) })
        }
        meta.addView(nameRow)
        // Reset time line: always on the card, tap to quick-set.
        val rLine = resetLine(account.resetAt)
        meta.addView(TextView(this).apply {
            text = if (rLine.isNotEmpty()) "⏰ $rLine" else "⏰ Set reset time"
            textSize = (settings.fontSize - 2).toFloat()
            setTypeface(typeface, if (rLine.isNotEmpty()) Typeface.BOLD else Typeface.NORMAL)
            setTextColor(when {
                rLine.startsWith("Reset done") -> Color.parseColor("#16A34A")
                rLine.isNotEmpty() -> Color.parseColor("#D97706")
                else -> muted
            })
            if (rLine.isEmpty()) alpha = 0.75f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(0, dp(1), 0, dp(1))
            setOnClickListener { showQuickResetDialog(account) }
        })
        if (dualUsage) {
            // Compact dual tracker (mockup): one line, then two thin bars.
            val countdown = resetCountdown(account.resetAt)
            meta.addView(TextView(this).apply {
                text = "Free $percent%  |  Referral $extraPercent%"
                textSize = (settings.fontSize - 2).toFloat()
                setTextColor(muted)
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
            })
            // percent/extraPercent are non-null here (dualUsage), smart-cast
            // does not cross the val, so use !! guarded by dualUsage.
            meta.addView(thinBar(percent!!, compact, referral = false).apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin =
                    dp(if (compact) 4 else 6)
            })
            meta.addView(thinBar(extraPercent!!, compact, referral = true))
        } else {
            // Sub line: group, service/email, reset countdown, note.
            meta.addView(TextView(this).apply {
                text = listOf(
                    account.group,
                    if (settings.showEmail && account.emailLabel.isNotEmpty()) {
                        "${preset.name} - ${account.emailLabel}"
                    } else preset.name,
                    formatUsageTime(todayUsageMs(account)).replace("Used", "Today"),
                    account.usageNote
                ).filter { it.isNotEmpty() }.joinToString(" · ")
                textSize = (settings.fontSize - 2).toFloat()
                setTextColor(muted)
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
            })
            // Segmented usage bar: 20 ticks, filled ticks = percent (5% each).
            if (percent != null) meta.addView(segmentedBar(percent, compact, small = false))
        }
        // Second tracker alone: extra / referral tokens, small bar labeled Extra.
        if (!dualUsage && (extraPercent != null || account.extraUsageNote.isNotEmpty())) {
            meta.addView(TextView(this).apply {
                text = listOf(
                    "Extra" + if (extraPercent != null) " $extraPercent%" else "",
                    account.extraUsageNote
                ).filter { it.isNotEmpty() }.joinToString(" · ")
                textSize = (settings.fontSize - 3).toFloat()
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.parseColor("#2563EB"))
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                setPadding(0, dp(if (compact) 4 else 6), 0, 0)
            })
            if (extraPercent != null) meta.addView(segmentedBar(extraPercent, compact, small = true))
        }
        row.addView(meta, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        // Quick Working toggle, always visible on the card.
        row.addView(Button(this).apply {
            text = if (account.working) "Stop" else "○ Work"
            textSize = (settings.fontSize - 3).toFloat()
            setTextColor(if (account.working) Color.parseColor("#1D4ED8") else muted)
            background = rounded(
                if (account.working) Color.parseColor("#DBEAFE") else panel,
                if (account.working) Color.parseColor("#93C5FD") else border,
                radiusDp = 999
            )
            setPadding(dp(10), dp(4), dp(10), dp(4))
            minWidth = 0
            minimumWidth = 0
            setOnClickListener { toggleWorking(account) }
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { leftMargin = dp(8) })
        return row
    }

    private fun setResetAt(account: Account, millis: Long) {
        account.resetAt = millis
        account.updatedAt = System.currentTimeMillis()
        store.save(accounts)
        refreshList()
        runSync(showResult = false)
    }

    // Quick reset-time picker from the card clock: presets (Claude free
    // limit is about +5h), manual date/time, or clear.
    private fun showQuickResetDialog(account: Account) {
        val now = System.currentTimeMillis()
        val items = arrayOf(
            "Reset in 1 hour", "Reset in 3 hours", "Reset in 5 hours",
            "Pick date / time...", "Clear reset time"
        )
        AlertDialog.Builder(this)
            .setTitle("Reset time — ${account.name}")
            .setItems(items) { _, which ->
                when (which) {
                    0 -> setResetAt(account, now + 3600000L)
                    1 -> setResetAt(account, now + 3 * 3600000L)
                    2 -> setResetAt(account, now + 5 * 3600000L)
                    3 -> {
                        val cal = Calendar.getInstance().apply {
                            if (account.resetAt > 0) timeInMillis = account.resetAt
                        }
                        DatePickerDialog(this, { _, y, mo, d ->
                            TimePickerDialog(this, { _, h, mi ->
                                val picked = Calendar.getInstance().apply {
                                    set(y, mo, d, h, mi, 0)
                                    set(Calendar.MILLISECOND, 0)
                                }
                                setResetAt(account, picked.timeInMillis)
                            }, cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE), false).show()
                        }, cal.get(Calendar.YEAR), cal.get(Calendar.MONTH),
                            cal.get(Calendar.DAY_OF_MONTH)).show()
                    }
                    4 -> setResetAt(account, 0L)
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun toggleWorking(account: Account) {
        account.working = !account.working
        account.updatedAt = System.currentTimeMillis()
        store.save(accounts)
        refreshList()
        runSync(showResult = false)
    }

    private fun showAccountMenu(account: Account) {
        val pinLabel = if (account.pinned) "Unpin" else "Pin to top"
        val workLabel = if (account.working) "Remove from working set" else "Add to working set"
        AlertDialog.Builder(this)
            .setTitle(account.name)
            .setItems(arrayOf("Open", workLabel, "Set reset time", pinLabel, "Edit", "Move up", "Move down", "Clear session / log out", "Delete")) { _, which ->
                when (which) {
                    0 -> openAccount(account)
                    1 -> toggleWorking(account)
                    2 -> showQuickResetDialog(account)
                    3 -> {
                        account.pinned = !account.pinned
                        account.updatedAt = System.currentTimeMillis()
                        store.save(accounts)
                        refreshList()
                        runSync(showResult = false)
                    }
                    4 -> showAccountDialog(account)
                    5 -> moveAccount(account, -1)
                    6 -> moveAccount(account, 1)
                    7 -> confirmClearSession(account)
                    8 -> confirmDelete(account)
                }
            }
            .show()
    }

    // ------------------------------------------------------------ auto-update
    // Checks the (editable) update URL for a newer GitHub release. The
    // releases repo is not public yet, so until the owner publishes it the
    // check simply reports it could not check. Installing downloads the
    // APK asset and hands it to Android's installer, which installs over
    // the current app — accounts and logged-in sessions are kept (never
    // uninstall first). No tokens or secrets are used.

    private fun currentVersionName(): String = try {
        @Suppress("DEPRECATION")
        packageManager.getPackageInfo(packageName, 0).versionName ?: "0.0.0"
    } catch (e: Exception) {
        "0.0.0"
    }

    private fun parseVersion(value: String): List<Int>? {
        val match = Regex("""^v?(\d+)\.(\d+)\.(\d+)""").find(value.trim()) ?: return null
        return match.groupValues.drop(1).map { it.toInt() }
    }

    private fun isNewerVersion(latest: String, current: String): Boolean {
        val a = parseVersion(latest) ?: return false
        val b = parseVersion(current) ?: return false
        for (i in 0..2) {
            if (a[i] != b[i]) return a[i] > b[i]
        }
        return false
    }

    private fun httpGetText(url: String): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 15000
        conn.readTimeout = 15000
        conn.setRequestProperty("User-Agent", "Multi-Account-Manager")
        conn.setRequestProperty("Accept", "application/vnd.github+json")
        try {
            if (conn.responseCode !in 200..299) {
                throw Exception("HTTP " + conn.responseCode)
            }
            return conn.inputStream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    // GitHub's unauthenticated API allows only 60 requests/hour per IP,
    // so shared IPs hit HTTP 403/429. Fallback: github.com/.../releases/
    // latest redirects to .../releases/tag/vX.Y.Z — the tag is enough,
    // and the APK asset name is fixed (Multi-Account-Manager-Android.apk).
    private fun fallbackRepo(url: String): Pair<String, String>? {
        val m = Regex("""api\.github\.com/repos/([^/]+)/([^/]+)/releases/latest""")
            .find(url) ?: return null
        return m.groupValues[1] to m.groupValues[2]
    }

    private fun checkViaFallback(url: String, current: String) {
        val (owner, repo) = fallbackRepo(url)
            ?: throw Exception("Could not check for updates")
        val page = "https://github.com/$owner/$repo/releases/latest"
        val conn = URL(page).openConnection() as HttpURLConnection
        conn.instanceFollowRedirects = false
        conn.connectTimeout = 15000
        conn.readTimeout = 15000
        conn.setRequestProperty("User-Agent", "Multi-Account-Manager")
        try {
            val location = conn.getHeaderField("Location")
                ?: throw Exception("Could not check for updates")
            val tag = Regex("""/releases/tag/(v?\d+\.\d+\.\d+)""")
                .find(location)?.groupValues?.get(1)
                ?: throw Exception("Could not check for updates")
            val latest = parseVersion(tag)?.joinToString(".")
                ?: throw Exception("Could not check for updates")
            if (!isNewerVersion(latest, current)) {
                runOnUiThread {
                    Toast.makeText(
                        this, "You're up to date (v$current).", Toast.LENGTH_LONG
                    ).show()
                }
                return
            }
            val apkName = "Multi-Account-Manager-Android.apk"
            val apkUrl = "https://github.com/$owner/$repo/releases/download/" +
                "v$latest/$apkName"
            runOnUiThread { showUpdateDialog(latest, current, apkUrl, apkName) }
        } finally {
            conn.disconnect()
        }
    }

    private fun checkForUpdates() {
        Toast.makeText(this, "Checking for updates...", Toast.LENGTH_SHORT).show()
        val url = settings.updateUrl.ifBlank { DEFAULT_UPDATE_URL }
        Thread {
            try {
                val release = JSONObject(httpGetText(url))
                val tag = release.optString("tag_name").ifBlank { release.optString("name") }
                val latest = parseVersion(tag)?.joinToString(".")
                    ?: throw Exception("No version found")
                val current = currentVersionName()
                if (!isNewerVersion(latest, current)) {
                    runOnUiThread {
                        Toast.makeText(
                            this, "You're up to date (v$current).", Toast.LENGTH_LONG
                        ).show()
                    }
                    return@Thread
                }
                var apkUrl = ""
                var apkName = "Multi-Account-Manager.apk"
                val assets = release.optJSONArray("assets")
                if (assets != null) {
                    for (i in 0 until assets.length()) {
                        val asset = assets.optJSONObject(i) ?: continue
                        val name = asset.optString("name")
                        if (name.endsWith(".apk", ignoreCase = true)) {
                            apkUrl = asset.optString("browser_download_url")
                            apkName = name
                            break
                        }
                    }
                }
                runOnUiThread { showUpdateDialog(latest, current, apkUrl, apkName) }
            } catch (e: Exception) {
                // Rate-limited (403/429): try the github.com redirect,
                // which is not API-rate-limited.
                val msg = e.message ?: ""
                if (msg.contains("HTTP 403") || msg.contains("HTTP 429")) {
                    try {
                        checkViaFallback(url, currentVersionName())
                        return@Thread
                    } catch (_: Exception) {
                        // fall through to friendly error
                    }
                }
                runOnUiThread {
                    Toast.makeText(
                        this,
                        "Could not check for updates. Please try again later.",
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        }.start()
    }

    private fun showUpdateDialog(
        latest: String, current: String, apkUrl: String, apkName: String
    ) {
        val builder = AlertDialog.Builder(this)
            .setTitle("Update available")
            .setMessage(
                "Version v$latest is available (you have v$current). " +
                    "Installing keeps your accounts and logins."
            )
            .setNegativeButton("Later", null)
        if (apkUrl.isNotBlank()) {
            builder.setPositiveButton("Download & Install") { _, _ ->
                downloadAndInstallUpdate(apkUrl, apkName)
            }
        } else {
            builder.setMessage(
                "Version v$latest is available (you have v$current), " +
                    "but no APK was attached to that release."
            )
        }
        builder.show()
    }

    private fun downloadAndInstallUpdate(apkUrl: String, apkName: String) {
        if (!packageManager.canRequestPackageInstalls()) {
            Toast.makeText(
                this,
                "Allow this app to install updates, then tap Check for updates again.",
                Toast.LENGTH_LONG
            ).show()
            try {
                startActivity(
                    Intent(
                        android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName")
                    )
                )
            } catch (e: Exception) { /* settings screen unavailable */ }
            return
        }
        val progressText = TextView(this).apply {
            text = "Downloading update..."
            setPadding(dp(24), dp(20), dp(24), dp(8))
        }
        val progress = AlertDialog.Builder(this)
            .setTitle("Updating")
            .setView(progressText)
            .setCancelable(false)
            .show()
        Thread {
            try {
                val dir = File(cacheDir, "updates").apply { mkdirs() }
                val safeName = apkName.replace(Regex("[^A-Za-z0-9._-]"), "_")
                val file = File(dir, safeName)
                val conn = URL(apkUrl).openConnection() as HttpURLConnection
                conn.connectTimeout = 30000
                conn.readTimeout = 60000
                conn.instanceFollowRedirects = true
                conn.setRequestProperty("User-Agent", "Multi-Account-Manager")
                try {
                    if (conn.responseCode !in 200..299) {
                        throw Exception("HTTP " + conn.responseCode)
                    }
                    val total = conn.contentLengthLong
                    var received = 0L
                    var lastPercent = -1
                    conn.inputStream.use { input ->
                        FileOutputStream(file).use { output ->
                            val buffer = ByteArray(64 * 1024)
                            while (true) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                output.write(buffer, 0, read)
                                received += read
                                if (total > 0) {
                                    val percent = (received * 100 / total).toInt()
                                    if (percent != lastPercent) {
                                        lastPercent = percent
                                        runOnUiThread {
                                            progressText.text =
                                                "Downloading update... $percent%"
                                        }
                                    }
                                }
                            }
                        }
                    }
                } finally {
                    conn.disconnect()
                }
                runOnUiThread {
                    progress.dismiss()
                    installApk(file)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    progress.dismiss()
                    Toast.makeText(
                        this, "Update download failed. Please try again.", Toast.LENGTH_LONG
                    ).show()
                }
            }
        }.start()
    }

    private fun installApk(file: File) {
        try {
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
        } catch (e: Exception) {
            Toast.makeText(this, "Could not start the installer.", Toast.LENGTH_LONG).show()
        }
    }

    // ------------------------------------------------------------ settings UI

    private fun labeledSpinner(
        container: LinearLayout,
        label: String,
        options: List<String>,
        selectedIndex: Int,
    ): Spinner {
        container.addView(TextView(this).apply {
            text = label
            setTextColor(muted)
            setPadding(0, dp(10), 0, 0)
        })
        val spinner = Spinner(this).apply {
            adapter = ArrayAdapter(
                this@MainActivity,
                android.R.layout.simple_spinner_dropdown_item,
                options
            )
            setSelection(selectedIndex.coerceIn(0, options.size - 1))
        }
        container.addView(spinner)
        return spinner
    }

    private fun showSettingsDialog() {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
        }
        val themeSpinner = labeledSpinner(
            container, "Theme",
            listOf("System", "Dark", "Light"),
            listOf("system", "dark", "light").indexOf(settings.theme)
        )
        val accentSpinner = labeledSpinner(
            container, "Accent color",
            ACCENT_COLORS.map { it.first },
            ACCENT_COLORS.indexOfFirst { it.second == settings.accent }
        )
        val sortSpinner = labeledSpinner(
            container, "Sort accounts",
            listOf("Pinned first, then name", "Name (A-Z)", "Recently used", "Reset soonest", "Usage lowest", "Manual (move up/down)"),
            listOf("pinned", "name", "recent", "reset", "usage", "manual").indexOf(settings.sort)
        )
        val densitySpinner = labeledSpinner(
            container, "List density",
            listOf("Comfortable", "Compact"),
            listOf("comfortable", "compact").indexOf(settings.density)
        )
        val fontSpinner = labeledSpinner(
            container, "Font size",
            listOf("Small", "Medium", "Large", "Extra large"),
            when {
                settings.fontSize <= 13 -> 0
                settings.fontSize <= 15 -> 1
                settings.fontSize <= 17 -> 2
                else -> 3
            }
        )
        val showEmailBox = CheckBox(this).apply {
            text = "Show email label in list"
            isChecked = settings.showEmail
            setPadding(0, dp(12), 0, 0)
        }
        container.addView(showEmailBox)
        val readyFirstBox = CheckBox(this).apply {
            text = "Ready accounts sorted to top"
            isChecked = settings.readyFirst
        }
        container.addView(readyFirstBox)
        container.addView(TextView(this).apply {
            text = "Services / presets (hide ones you don't use; add your own)"
            setTextColor(muted); setPadding(0, dp(14), 0, dp(4))
        })
        val presetList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        container.addView(presetList)
        fun renderPresetList() {
            presetList.removeAllViews()
            val customIds = settings.customPresets.map { it.id }.toSet()
            for (preset in allPresets()) {
                val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                row.addView(TextView(this).apply {
                    text = preset.name + (if (preset.id in customIds) " (custom)" else "") +
                        (if (preset.id in settings.hiddenServices) " — hidden" else "")
                    setTextColor(textColor)
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                row.addView(Button(this).apply {
                    text = if (preset.id in settings.hiddenServices) "Show" else "Hide"
                    setOnClickListener {
                        saveMeta { s -> s.copy(hiddenServices =
                            if (preset.id in s.hiddenServices)
                                s.hiddenServices - preset.id
                            else s.hiddenServices + preset.id) }
                        renderPresetList()
                    }
                })
                if (preset.id in customIds) {
                    row.addView(Button(this).apply {
                        text = "Delete"
                        setOnClickListener {
                            saveMeta { s -> s.copy(
                                customPresets = s.customPresets.filter { it.id != preset.id },
                                hiddenServices = s.hiddenServices - preset.id) }
                            renderPresetList()
                        }
                    })
                }
                presetList.addView(row)
            }
            for (cat in settings.hiddenCategories) {
                val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                row.addView(TextView(this).apply {
                    text = "Category: $cat — hidden"; setTextColor(textColor)
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                row.addView(Button(this).apply {
                    text = "Show"
                    setOnClickListener {
                        saveMeta { s -> s.copy(hiddenCategories =
                            s.hiddenCategories.filter { it != cat }) }
                        renderPresetList()
                    }
                })
                presetList.addView(row)
            }
        }
        renderPresetList()
        container.addView(Button(this).apply {
            text = "+ Add custom preset"
            setOnClickListener {
                promptText("Add custom preset", "Preset name (e.g. ChatGPT)", "") { name ->
                    if (name.isNotEmpty()) {
                        promptText("Add custom preset", "Start URL (https://…)", "https://") { url ->
                            if (url.startsWith("http://") || url.startsWith("https://")) {
                                saveMeta { s -> s.copy(customPresets = s.customPresets +
                                    CustomPreset("custom-" + System.currentTimeMillis().toString(36),
                                        name, url, "#64748b")) }
                                renderPresetList()
                            }
                        }
                    }
                }
            }
        })
        container.addView(TextView(this).apply {
            text = "Account list backup (no passwords or logins in the file)"
            setTextColor(muted); setPadding(0, dp(14), 0, dp(4))
        })
        container.addView(Button(this).apply {
            text = "Export backup"
            setOnClickListener {
                val stamp = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(java.util.Date())
                startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE); type = "application/json"
                    putExtra(Intent.EXTRA_TITLE, "multi-account-manager-backup-$stamp.json")
                }, 4712)
            }
        })
        container.addView(Button(this).apply {
            text = "Import backup"
            setOnClickListener {
                startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE); type = "application/json"
                }, 4713)
            }
        })
        container.addView(TextView(this).apply {
            text = "Update URL (where the app checks for new versions)"
            setTextColor(muted)
            setPadding(0, dp(12), 0, 0)
        })
        val updateUrlInput = EditText(this).apply {
            hint = DEFAULT_UPDATE_URL
            setText(settings.updateUrl)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(false)
        }
        container.addView(updateUrlInput)
        container.addView(TextView(this).apply {
            text = "Version " + currentVersionName() + ". Updates are not published yet, " +
                "so checks will say they could not check until the releases page is made " +
                "public or a working link is pasted above. Installing an update keeps " +
                "your accounts and logins."
            setTextColor(muted)
            textSize = 12f
            setPadding(0, dp(10), 0, 0)
        })
        container.addView(TextView(this).apply {
            text = "Settings stay on this phone. Account color, icon letters, pin, working set and usage tracker sync with the account list."
            setTextColor(muted)
            textSize = 12f
            setPadding(0, dp(10), 0, 0)
        })

        AlertDialog.Builder(this)
            .setTitle("Settings")
            .setView(ScrollView(this).apply { addView(container) })
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save") { _, _ ->
                applySettings(
                    AppSettings(
                        theme = listOf("system", "dark", "light")[themeSpinner.selectedItemPosition],
                        accent = ACCENT_COLORS[accentSpinner.selectedItemPosition].second,
                        sort = listOf("pinned", "name", "recent", "reset", "usage", "manual")[sortSpinner.selectedItemPosition],
                        density = listOf("comfortable", "compact")[densitySpinner.selectedItemPosition],
                        fontSize = listOf(13, 15, 17, 18)[fontSpinner.selectedItemPosition],
                        showEmail = showEmailBox.isChecked,
                        updateUrl = updateUrlInput.text.toString(),
                        categories = settings.categories,
                        hiddenServices = settings.hiddenServices,
                        hiddenCategories = settings.hiddenCategories,
                        customPresets = settings.customPresets,
                        metaUpdatedAt = settings.metaUpdatedAt,
                        readyFirst = readyFirstBox.isChecked,
                        accountOrder = settings.accountOrder,
                    )
                )
            }
            .show()
    }

    private fun showAccountDialog(existing: Account?) {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
        }
        val nameInput = EditText(this).apply {
            hint = "Display name, e.g. Claude - Geo Arena"
            setText(existing?.name ?: "")
        }
        val serviceOptions = visiblePresets().toMutableList()
        if (existing != null && serviceOptions.none { it.id == existing.service }) {
            serviceOptions.add(presetById(existing.service))
        }
        val serviceSpinner = Spinner(this).apply {
            adapter = ArrayAdapter(
                this@MainActivity,
                android.R.layout.simple_spinner_dropdown_item,
                serviceOptions.map { it.name }
            )
            setSelection(serviceOptions.indexOfFirst { it.id == (existing?.service ?: "Muse") }.coerceAtLeast(0))
        }
        val emailInput = EditText(this).apply {
            hint = "Email label (just a label, no password)"
            setText(existing?.emailLabel ?: "")
        }
        val categoryOptions = listOf("No category") + allCategories() + "+ New category…"
        val groupSpinner = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity,
                android.R.layout.simple_spinner_dropdown_item, categoryOptions)
            setSelection(categoryOptions.indexOf(existing?.group?.trim() ?: "")
                .let { if (it < 0) 0 else it })
        }
        val groupInput = EditText(this).apply {
            hint = "New category name"
            visibility = View.GONE
        }
        groupSpinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, pos: Int, id: Long) {
                groupInput.visibility =
                    if (categoryOptions[pos] == "+ New category…") View.VISIBLE else View.GONE
            }
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        var dialogAvatar = existing?.avatar ?: ""
        val avatarLabel = TextView(this).apply {
            text = "Avatar: " + when {
                dialogAvatar.startsWith("data:image/") -> "photo"
                dialogAvatar.isNotEmpty() -> dialogAvatar
                else -> "icon letters / initials"
            }
            setTextColor(muted); setPadding(0, dp(10), 0, 0)
        }
        val emojiRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        listOf("🤖","🦊","🐼","🦁","🚀","🎬","🎮","📚","🌍","⭐","🔥","🧠").forEach { emoji ->
            emojiRow.addView(Button(this).apply {
                text = emoji; minWidth = 0; minimumWidth = 0
                setPadding(dp(4), dp(2), dp(4), dp(2)); background = null
                setOnClickListener { dialogAvatar = emoji; avatarLabel.text = "Avatar: $emoji" }
            })
        }
        val avatarButtons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        avatarButtons.addView(Button(this).apply {
            text = "Upload photo"
            setOnClickListener {
                pendingAvatarCallback = { encoded ->
                    dialogAvatar = encoded; avatarLabel.text = "Avatar: photo"
                }
                startActivityForResult(
                    Intent(Intent.ACTION_GET_CONTENT).apply { type = "image/*" }, 4711)
            }
        })
        avatarButtons.addView(Button(this).apply {
            text = "No avatar"
            setOnClickListener { dialogAvatar = ""; avatarLabel.text = "Avatar: icon letters / initials" }
        })
        val colorOptions = listOf("Auto (service color)" to "") + ACCENT_COLORS
        val colorSpinner = labeledSpinner(
            container, "Icon color",
            colorOptions.map { it.first },
            colorOptions.indexOfFirst { it.second == (existing?.color ?: "") }
        )
        val iconInput = EditText(this).apply {
            hint = "Icon letters (optional, max 2 - blank = initials)"
            setText(existing?.icon ?: "")
        }
        val pinnedBox = CheckBox(this).apply {
            text = "Pin to top (favorite)"
            isChecked = existing?.pinned == true
        }
        val workingBox = CheckBox(this).apply {
            text = "Working now (in my working set)"
            isChecked = existing?.working == true
        }
        val usagePercentInput = EditText(this).apply {
            hint = "Usage % (optional, 0-100 - blank = not tracked)"
            inputType = InputType.TYPE_CLASS_NUMBER
            setText(existing?.usagePercent?.toString() ?: "")
        }
        var resetAtMillis = existing?.resetAt ?: 0L
        val resetFormat = SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault())
        val resetButton = Button(this).apply {
            text = if (resetAtMillis > 0) {
                "Usage resets: " + resetFormat.format(java.util.Date(resetAtMillis))
            } else "Set usage reset date/time (optional)"
            setOnClickListener {
                val cal = Calendar.getInstance().apply {
                    if (resetAtMillis > 0) timeInMillis = resetAtMillis
                }
                DatePickerDialog(this@MainActivity, { _, year, month, day ->
                    TimePickerDialog(this@MainActivity, { _, hour, minute ->
                        cal.set(year, month, day, hour, minute, 0)
                        cal.set(Calendar.MILLISECOND, 0)
                        resetAtMillis = cal.timeInMillis
                        text = "Usage resets: " + resetFormat.format(java.util.Date(resetAtMillis))
                    }, cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE), false).show()
                }, cal.get(Calendar.YEAR), cal.get(Calendar.MONTH),
                    cal.get(Calendar.DAY_OF_MONTH)).show()
            }
        }
        val resetClearButton = Button(this).apply {
            text = "Clear reset time"
            setOnClickListener {
                resetAtMillis = 0L
                resetButton.text = "Set usage reset date/time (optional)"
            }
        }
        val usageNoteInput = EditText(this).apply {
            hint = "Usage note / status (optional)"
            setText(existing?.usageNote ?: "")
        }
        val extraUsagePercentInput = EditText(this).apply {
            hint = "Extra / referral token usage % (optional, 0-100)"
            inputType = InputType.TYPE_CLASS_NUMBER
            setText(existing?.extraUsagePercent?.toString() ?: "")
        }
        val extraUsageNoteInput = EditText(this).apply {
            hint = "Extra token note (optional, e.g. referral tokens)"
            setText(existing?.extraUsageNote ?: "")
        }
        val urlInput = EditText(this).apply {
            hint = "Start URL, https://..."
            setText(existing?.startUrl ?: Presets.byId("Muse").url)
        }
        var firstSelection = true
        serviceSpinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                if (firstSelection) { firstSelection = false; return }
                val preset = serviceOptions[position]
                if (preset.url.isNotEmpty()) urlInput.setText(preset.url)
                if (nameInput.text.isBlank() && preset.id != "custom") {
                    nameInput.setText("${preset.name} - ")
                }
            }
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        // colorSpinner's label + spinner were already added by labeledSpinner;
        // add the rest in a sensible order around them.
        container.addView(nameInput, 0)
        container.addView(serviceSpinner, 1)
        container.addView(emailInput, 2)
        container.addView(groupSpinner, 3)
        container.addView(groupInput, 4)
        container.addView(avatarLabel)
        container.addView(HorizontalScrollView(this).apply { addView(emojiRow) })
        container.addView(avatarButtons)
        container.addView(iconInput)
        container.addView(pinnedBox)
        container.addView(workingBox)
        container.addView(usagePercentInput)
        container.addView(resetButton)
        container.addView(resetClearButton)
        container.addView(usageNoteInput)
        container.addView(extraUsagePercentInput)
        container.addView(extraUsageNoteInput)
        container.addView(urlInput)

        AlertDialog.Builder(this)
            .setTitle(if (existing == null) "Add account" else "Edit account")
            .setView(ScrollView(this).apply { addView(container) })
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save") { _, _ ->
                val name = nameInput.text.toString().trim()
                val url = urlInput.text.toString().trim()
                val service = serviceOptions[serviceSpinner.selectedItemPosition].id
                val group = when (val sel = categoryOptions[groupSpinner.selectedItemPosition]) {
                    "No category" -> ""
                    "+ New category…" -> groupInput.text.toString().trim()
                    else -> sel
                }
                val color = colorOptions[colorSpinner.selectedItemPosition].second
                val icon = Account.sanitizeIcon(iconInput.text.toString())
                val usagePercent = Account.sanitizeUsagePercent(usagePercentInput.text.toString())
                val usageNote = Account.sanitizeUsageNote(usageNoteInput.text.toString())
                val extraUsagePercent = Account.sanitizeUsagePercent(extraUsagePercentInput.text.toString())
                val extraUsageNote = Account.sanitizeUsageNote(extraUsageNoteInput.text.toString())
                if (group.isNotEmpty() && group !in allCategories()) {
                    settings = settings.copy(
                        categories = (settings.categories + group).distinct(),
                        hiddenCategories = settings.hiddenCategories.filter { it != group },
                        metaUpdatedAt = System.currentTimeMillis()).sanitized()
                    store.saveSettings(settings)
                }
                when {
                    name.isEmpty() -> toast("Account name is required.")
                    !url.startsWith("http://") && !url.startsWith("https://") ->
                        toast("Start URL must begin with http:// or https://")
                    existing == null -> {
                        val account = Account(
                            name = name,
                            service = service,
                            emailLabel = emailInput.text.toString().trim(),
                            startUrl = url,
                            group = group,
                            avatar = dialogAvatar,
                            color = color,
                            icon = icon,
                            pinned = pinnedBox.isChecked,
                            working = workingBox.isChecked,
                            usagePercent = usagePercent,
                            resetAt = resetAtMillis,
                            usageNote = usageNote,
                            extraUsagePercent = extraUsagePercent,
                            extraUsageNote = extraUsageNote,
                        )
                        accounts.add(account)
                        store.save(accounts)
                        refreshList()
                        runSync(showResult = false)
                        openAccount(account)
                    }
                    else -> {
                        existing.name = name
                        existing.service = service
                        existing.emailLabel = emailInput.text.toString().trim()
                        existing.startUrl = url
                        existing.group = group
                        existing.avatar = dialogAvatar
                        existing.color = color
                        existing.icon = icon
                        existing.pinned = pinnedBox.isChecked
                        existing.working = workingBox.isChecked
                        existing.usagePercent = usagePercent
                        existing.resetAt = resetAtMillis
                        existing.usageNote = usageNote
                        existing.extraUsagePercent = extraUsagePercent
                        existing.extraUsageNote = extraUsageNote
                        existing.updatedAt = System.currentTimeMillis()
                        store.save(accounts)
                        refreshList()
                        runSync(showResult = false)
                    }
                }
            }
            .show()
    }

    private fun confirmClearSession(account: Account) {
        AlertDialog.Builder(this)
            .setTitle("Log out ${account.name}?")
            .setMessage("This clears only this account's session data. Other accounts stay logged in.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Log out") { _, _ ->
                clearSession(account)
                toast("${account.name} logged out.")
            }
            .show()
    }

    private fun confirmDelete(account: Account) {
        AlertDialog.Builder(this)
            .setTitle("Delete ${account.name}?")
            .setMessage("The account and its saved session will be removed. This cannot be undone.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Delete") { _, _ ->
                clearSession(account)
                accounts.remove(account)
                store.save(accounts)
                val tombstones = store.loadTombstones()
                tombstones.removeAll { it.id == account.id }
                tombstones.add(Tombstone(account.id, System.currentTimeMillis()))
                store.saveTombstones(tombstones)
                if (currentAccount?.id == account.id) showList()
                refreshList()
                runSync(showResult = false)
            }
            .show()
    }

    // ---------------------------------------------------- Firebase sync

    private fun showFirebaseDialog() {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(4))
        }
        container.addView(TextView(this).apply {
            text = "Your account list (names, groups, colors, usage tracker) syncs to your other devices. Passwords and logged-in sessions never sync - you sign in to each service on each device."
            textSize = (settings.fontSize - 2).toFloat()
            setTextColor(muted)
            setPadding(0, 0, 0, dp(10))
        })
        val emailInput = EditText(this).apply {
            hint = "Gmail address"
            inputType = InputType.TYPE_CLASS_TEXT or
                InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
        }
        container.addView(emailInput)
        val passwordInput = EditText(this).apply {
            hint = "Password"
            inputType = InputType.TYPE_CLASS_TEXT or
                InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        container.addView(passwordInput)
        container.addView(Button(this).apply {
            text = "Forgot password?"
            setOnClickListener {
                val email = emailInput.text.toString()
                if (!FirebaseSync.isGmailAddress(email)) {
                    emailInput.error = FirebaseSync.GMAIL_ONLY_MESSAGE
                    toast("Enter your Gmail address first, then tap Forgot password.")
                } else {
                    toast("Sending password reset email...")
                    Thread {
                        try {
                            firebase.sendPasswordReset(email)
                            runOnUiThread {
                                toast("Password reset email sent. Check your Gmail inbox.")
                            }
                        } catch (e: Exception) {
                            runOnUiThread {
                                toast(e.message ?: "Could not send reset email.")
                            }
                        }
                    }.start()
                }
            }
        })
        val dialog = AlertDialog.Builder(this)
            .setTitle("Account sync (Firebase)")
            .setView(container)
            .setNegativeButton("Cancel", null)
            .setNeutralButton("Register", null)
            .setPositiveButton("Log in", null)
            .create()
        dialog.setOnShowListener {
            val submit = { register: Boolean ->
                val email = emailInput.text.toString()
                val password = passwordInput.text.toString()
                if (!FirebaseSync.isGmailAddress(email)) {
                    emailInput.error = FirebaseSync.GMAIL_ONLY_MESSAGE
                    toast(FirebaseSync.GMAIL_ONLY_MESSAGE)
                } else {
                toast(if (register) "Creating account..." else "Logging in...")
                Thread {
                    try {
                        if (register) firebase.register(email, password)
                        else firebase.login(email, password)
                        runOnUiThread {
                            dialog.dismiss()
                            toast("Logged in as ${firebase.email}. Syncing account list...")
                            refreshList()
                            runFirebaseSync(showResult = true)
                        }
                    } catch (e: Exception) {
                        runOnUiThread { toast(e.message ?: "Could not log in.") }
                    }
                }.start()
                }
            }
            dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener { submit(false) }
            dialog.getButton(AlertDialog.BUTTON_NEUTRAL)
                .setOnClickListener { submit(true) }
        }
        dialog.show()
    }

    private fun todayUsageMs(a: Account): Long {
        val key = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(java.util.Date())
        return if (a.usageDay == key) maxOf(0L, a.todayUsageMs) else 0L
    }
    private fun formatUsageTime(ms: Long): String {
        val totalMin = ms / 60000
        if (totalMin < 1) return ""
        val h = totalMin / 60
        val m = totalMin % 60
        return "Used " + (if (h > 0) "${h}h " else "") + "${m}m"
    }

    /** Every account with a limit reset time, soonest first. */
    private fun showLimitResets() {
        val withReset = accounts.filter { it.resetAt > 0 }
            .sortedBy { it.resetAt }
        val message = if (withReset.isEmpty()) {
            "No accounts have a limit reset time yet. Tap the clock on an account card to set one."
        } else withReset.joinToString("\n\n") { account ->
            account.name +
                (account.usagePercent?.let { " · $it% used" } ?: "") +
                " · " + resetCountdown(account.resetAt).ifEmpty { "reset passed" } +
                " (" + java.text.DateFormat.getDateTimeInstance()
                    .format(java.util.Date(account.resetAt)) + ")" +
                formatUsageTime(todayUsageMs(account)).let {
                    if (it.isEmpty()) "" else " · " + it.replace("Used", "Today")
                }
        }
        AlertDialog.Builder(this)
            .setTitle("Limit resets")
            .setMessage(message)
            .setPositiveButton("Close", null)
            .show()
    }

    private fun resendVerification() {
        toast("Sending verification email...")
        Thread {
            try {
                firebase.sendEmailVerification()
                runOnUiThread {
                    toast("Verification email sent — check Spam folder if not in inbox. Then tap Check verification.")
                    refreshList()
                }
            } catch (e: Exception) {
                runOnUiThread { toast(e.message ?: "Could not send verification email.") }
            }
        }.start()
    }

    private fun checkVerification() {
        Thread {
            try {
                val verified = firebase.refreshEmailVerified()
                runOnUiThread {
                    toast(if (verified) "Email verified ✓" else "Not verified yet. Open the verification email first.")
                    refreshList()
                }
            } catch (e: Exception) {
                runOnUiThread { toast(e.message ?: "Could not check verification.") }
            }
        }.start()
    }

    private fun confirmFirebaseLogout() {
        AlertDialog.Builder(this)
            .setTitle("Log out of Firebase sync?")
            .setMessage("Your accounts stay on this phone; they just stop syncing.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Log out") { _, _ ->
                firebase.logout()
                refreshList()
                toast("Logged out. Account list stays on this phone.")
            }
            .show()
    }

    /** Background Firebase sync; silently skipped when logged out. */
    private fun runFirebaseSync(showResult: Boolean) {
        if (!firebase.configured || !firebase.loggedIn) {
            if (showResult) toast("Log in to sync with Firebase.")
            return
        }
        Thread {
            try {
                val removedIds = firebase.syncNow(store, accounts) ?: emptyList()
                runOnUiThread {
                    for (id in removedIds) {
                        sessions.remove(id)?.close()
                        ensureRuntime().storageController.clearDataForSessionContext(id)
                        if (currentAccount?.id == id) showList()
                    }
                    refreshList()
                    if (showResult) toast("Synced ${accounts.size} account(s).")
                }
            } catch (e: Exception) {
                runOnUiThread {
                    refreshList()
                    if (showResult) toast("Sync failed: ${e.message}")
                }
            }
        }.start()
    }

    /**
     * Background Firebase account sync (when logged in). Logged out
     * the app is local-only and this silently does nothing.
     */
    private fun runSync(showResult: Boolean) {
        runFirebaseSync(showResult = showResult)
    }

    // ------------------------------------------------------------- browser UI

    private fun buildBrowserScreen(): LinearLayout {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bg)
        }
        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(panel)
            setPadding(dp(6), dp(6), dp(10), dp(6))
        }
        backButton = toolbarButton("←") { currentSession()?.goBack() }
        forwardButton = toolbarButton("→") { currentSession()?.goForward() }
        toolbar.addView(backButton)
        toolbar.addView(forwardButton)
        toolbar.addView(toolbarButton("⟳") { currentSession()?.reload() })
        toolbar.addView(toolbarButton("⌂") {
            currentAccount?.let { currentSession()?.loadUri(it.startUrl) }
        })
        urlLabel = TextView(this).apply {
            textSize = 12f
            setTextColor(muted)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            background = rounded(bg, border)
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        toolbar.addView(urlLabel, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            .apply { leftMargin = dp(6); rightMargin = dp(6) })
        toolbar.addView(toolbarButton("Accounts") { showList() })
        layout.addView(toolbar, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ))

        geckoView = GeckoView(this)
        layout.addView(geckoView, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ))
        return layout
    }

    private fun toolbarButton(label: String, onClick: () -> Unit): Button =
        Button(this).apply {
            text = label
            setTextColor(textColor)
            background = null
            minWidth = 0
            minimumWidth = 0
            setPadding(dp(10), dp(6), dp(10), dp(6))
            setOnClickListener { onClick() }
        }

    private fun ensureRuntime(): GeckoRuntime {
        return runtime ?: GeckoRuntime.create(this).also { runtime = it }
    }

    private fun currentSession(): GeckoSession? = currentAccount?.let { sessions[it.id] }

    private fun flushUsageTime() {
        val current = currentAccount
        if (current != null && activeSince > 0) {
            val end = System.currentTimeMillis()
            val add = end - activeSince
            if (add > 0) {
                current.totalUsageMs += add
                var cursor = activeSince
                val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)
                while (cursor < end) {
                    val cal = Calendar.getInstance().apply { timeInMillis = cursor
                        set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0)
                        set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
                        add(Calendar.DAY_OF_YEAR, 1) }
                    val chunkEnd = minOf(end, cal.timeInMillis)
                    val key = fmt.format(java.util.Date(cursor))
                    if (current.usageDay != key) { current.usageDay = key; current.todayUsageMs = 0L }
                    current.todayUsageMs += chunkEnd - cursor
                    cursor = chunkEnd
                }
                store.save(accounts)
            }
        }
        activeSince = if (current != null) System.currentTimeMillis() else 0L
    }

    private fun openAccount(account: Account) {
        if (currentAccount?.id != account.id) flushUsageTime()
        currentAccount = account
        activeSince = System.currentTimeMillis()
        // Local last-used for "recently used" sorting; does not bump
        // updatedAt, so opening an account never overwrites a newer
        // edit from the other device during sync.
        account.lastUsedAt = System.currentTimeMillis()
        store.save(accounts)
        val session = sessions.getOrPut(account.id) {
            // contextId = account id is the isolation key: this account's
            // cookies/localStorage are partitioned from every other account.
            val sessionSettings = GeckoSessionSettings.Builder()
                .contextId(account.id)
                .build()
            GeckoSession(sessionSettings).apply {
                navigationDelegate = object : GeckoSession.NavigationDelegate {
                    override fun onLocationChange(
                        session: GeckoSession,
                        url: String?,
                        perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>,
                        hasUserGesture: Boolean,
                    ) {
                        if (currentAccount?.id == account.id && !url.isNullOrEmpty()) {
                            urlLabel.text = url
                        }
                    }

                    override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) {
                        if (currentAccount?.id == account.id) {
                            this@MainActivity.canGoBack = canGoBack
                            backButton.isEnabled = canGoBack
                        }
                    }

                    override fun onCanGoForward(session: GeckoSession, canGoForward: Boolean) {
                        if (currentAccount?.id == account.id) {
                            this@MainActivity.canGoForward = canGoForward
                            forwardButton.isEnabled = canGoForward
                        }
                    }
                }
                open(ensureRuntime())
                loadUri(account.startUrl)
            }
        }
        geckoView.setSession(session)
        urlLabel.text = account.startUrl
        listScreen.visibility = View.GONE
        browserScreen.visibility = View.VISIBLE
    }

    private fun showList() {
        flushUsageTime(); activeSince = 0L
        browserScreen.visibility = View.GONE
        listScreen.visibility = View.VISIBLE
        refreshList()
    }

    /**
     * Log out one account: close its session first (Mozilla warns an open
     * session may re-accumulate cleared data), then clear only that
     * account's context data.
     */
    private fun clearSession(account: Account) {
        sessions.remove(account.id)?.close()
        ensureRuntime().storageController.clearDataForSessionContext(account.id)
        if (currentAccount?.id == account.id) showList()
    }

    // Hardware-keyboard shortcuts: Ctrl+1..9 jumps to the Nth account,
    // Ctrl+Tab / Ctrl+Shift+Tab cycles (same as PC).
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN && event.isCtrlPressed &&
            !event.isAltPressed && accounts.isNotEmpty()
        ) {
            val digit = when (event.keyCode) {
                in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 ->
                    event.keyCode - KeyEvent.KEYCODE_1
                else -> -1
            }
            val target = when {
                digit >= 0 -> accounts.getOrNull(digit)
                event.keyCode == KeyEvent.KEYCODE_TAB -> {
                    val idx = accounts.indexOfFirst { it.id == currentAccount?.id }
                    val step = if (event.isShiftPressed) -1 else 1
                    accounts[(idx + step + accounts.size) % accounts.size]
                }
                else -> null
            }
            if (target != null) {
                openAccount(target)
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        when {
            browserScreen.visibility == View.VISIBLE && canGoBack -> currentSession()?.goBack()
            browserScreen.visibility == View.VISIBLE -> showList()
            else -> super.onBackPressed()
        }
    }

    override fun onDestroy() {
        flushUsageTime(); activeSince = 0L
        readyHandler.removeCallbacks(readyRefresh)
        sessions.values.forEach { it.close() }
        sessions.clear()
        super.onDestroy()
    }

    // ---------------------------------------------------------------- helpers

    private fun initials(name: String): String =
        name.trim().split(Regex("\\s+"))
            .filter { it.firstOrNull()?.isLetterOrDigit() == true }
            .take(2)
            .mapNotNull { it.firstOrNull()?.uppercase() }
            .joinToString("").ifEmpty { "?" }

    private fun rounded(fill: Int, stroke: Int, radiusDp: Int = 10): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(fill)
            setStroke(dp(1), stroke)
        }

    private fun matchParent(): FrameLayout.LayoutParams =
        FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun toast(message: String) =
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()

    companion object {
    }
}
