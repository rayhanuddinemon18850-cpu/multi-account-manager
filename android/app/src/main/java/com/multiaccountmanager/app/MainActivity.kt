package com.multiaccountmanager.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.app.AlertDialog
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView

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
 */
class MainActivity : Activity() {

    private lateinit var store: AccountStore
    private var accounts: MutableList<Account> = mutableListOf()

    private var runtime: GeckoRuntime? = null
    // account id -> open session (kept alive so switching is instant)
    private val sessions = mutableMapOf<String, GeckoSession>()
    private var currentAccount: Account? = null
    private var canGoBack = false
    private var canGoForward = false

    private lateinit var listScreen: LinearLayout
    private lateinit var browserScreen: LinearLayout
    private lateinit var accountListView: ListView
    private lateinit var searchInput: EditText
    private lateinit var geckoView: GeckoView
    private lateinit var urlLabel: TextView
    private lateinit var backButton: Button
    private lateinit var forwardButton: Button
    private lateinit var syncStatusLabel: TextView
    private lateinit var syncNowButton: Button

    private val bg = Color.parseColor("#0F172A")
    private val panel = Color.parseColor("#16213A")
    private val border = Color.parseColor("#2A3A5F")
    private val textColor = Color.parseColor("#E8EEFC")
    private val muted = Color.parseColor("#93A4C4")
    private val accent = Color.parseColor("#7C5CFF")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = AccountStore(this)
        accounts = store.load()

        val root = FrameLayout(this).apply { setBackgroundColor(bg) }
        listScreen = buildListScreen()
        browserScreen = buildBrowserScreen()
        browserScreen.visibility = View.GONE
        root.addView(listScreen, matchParent())
        root.addView(browserScreen, matchParent())
        setContentView(root)
        refreshList()
        runSync(showResult = false) // pull latest account list on start
    }

    // ---------------------------------------------------------------- list UI

    private fun buildListScreen(): LinearLayout {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(20), dp(18), dp(16))
            setBackgroundColor(bg)
        }
        layout.addView(TextView(this).apply {
            text = "Multi Account Manager"
            textSize = 22f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(textColor)
        })
        layout.addView(TextView(this).apply {
            text = "Each account keeps its own logged-in session. Tap an account to open it; long-press for edit / log out / delete."
            textSize = 13f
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

        accountListView = ListView(this).apply {
            divider = null
            dividerHeight = dp(8)
            setOnItemClickListener { _, _, position, _ ->
                visibleAccounts().getOrNull(position)?.let { openAccount(it) }
            }
            setOnItemLongClickListener { _, _, position, _ ->
                visibleAccounts().getOrNull(position)?.let { showAccountMenu(it) }
                true
            }
        }
        layout.addView(accountListView, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ))

        syncStatusLabel = TextView(this).apply {
            textSize = 12f
            setTextColor(muted)
            setPadding(dp(2), dp(10), dp(2), dp(6))
        }
        layout.addView(syncStatusLabel)
        val syncRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        syncRow.addView(Button(this).apply {
            text = "Choose Drive folder"
            setTextColor(textColor)
            background = rounded(panel, border)
            setOnClickListener { pickSyncFolder() }
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            .apply { rightMargin = dp(8) })
        syncNowButton = Button(this).apply {
            text = "Sync now"
            setTextColor(textColor)
            background = rounded(panel, border)
            setOnClickListener { runSync(showResult = true) }
        }
        syncRow.addView(syncNowButton, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        layout.addView(syncRow)

        layout.addView(Button(this).apply {
            text = "+  Add account"
            setTextColor(Color.WHITE)
            background = rounded(accent, accent)
            setOnClickListener { showAccountDialog(null) }
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(12) })

        return layout
    }

    private fun visibleAccounts(): List<Account> {
        val query = searchInput.text.toString().trim().lowercase()
        if (query.isEmpty()) return accounts
        return accounts.filter {
            listOf(it.name, it.emailLabel, it.group, Presets.byId(it.service).name)
                .joinToString(" ").lowercase().contains(query)
        }
    }

    private fun refreshList() {
        if (!::accountListView.isInitialized) return
        if (::syncStatusLabel.isInitialized) {
            val folder = store.syncFolderUri
            syncNowButton.isEnabled = folder != null
            syncStatusLabel.text = if (folder == null) {
                "Google Drive sync: no folder chosen. Account list only - passwords/sessions never sync."
            } else {
                val last = store.lastSyncAt
                "Google Drive sync folder chosen." +
                    if (last > 0) " Last synced " + java.text.DateFormat.getDateTimeInstance()
                        .format(java.util.Date(last)) + "."
                    else " Tap Sync now."
            }
        }
        val visible = visibleAccounts().sortedWith(
            compareBy<Account> { it.group.lowercase() }.thenBy { it.name.lowercase() }
        )
        accountListView.adapter = object : ArrayAdapter<Account>(this, 0, visible) {
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                val account = getItem(position)!!
                val preset = Presets.byId(account.service)
                val row = LinearLayout(this@MainActivity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    background = rounded(panel, border)
                    setPadding(dp(14), dp(12), dp(14), dp(12))
                }
                row.addView(TextView(this@MainActivity).apply {
                    text = initials(account.name)
                    gravity = Gravity.CENTER
                    setTextColor(Color.WHITE)
                    setTypeface(typeface, Typeface.BOLD)
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(preset.color)
                    }
                }, LinearLayout.LayoutParams(dp(42), dp(42)).apply { rightMargin = dp(12) })

                val meta = LinearLayout(this@MainActivity).apply {
                    orientation = LinearLayout.VERTICAL
                }
                meta.addView(TextView(this@MainActivity).apply {
                    text = account.name
                    textSize = 16f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(textColor)
                })
                meta.addView(TextView(this@MainActivity).apply {
                    text = listOf(
                        account.group,
                        if (account.emailLabel.isNotEmpty()) {
                            "${preset.name} - ${account.emailLabel}"
                        } else preset.name
                    ).filter { it.isNotEmpty() }.joinToString(" · ")
                    textSize = 13f
                    setTextColor(muted)
                })
                row.addView(meta, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                return row
            }
        }
        if (accounts.isEmpty()) {
            Toast.makeText(this, "No accounts yet. Add your first account below.", Toast.LENGTH_LONG).show()
        }
    }

    private fun showAccountMenu(account: Account) {
        AlertDialog.Builder(this)
            .setTitle(account.name)
            .setItems(arrayOf("Open", "Edit", "Clear session / log out", "Delete")) { _, which ->
                when (which) {
                    0 -> openAccount(account)
                    1 -> showAccountDialog(account)
                    2 -> confirmClearSession(account)
                    3 -> confirmDelete(account)
                }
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
        val serviceSpinner = Spinner(this).apply {
            adapter = ArrayAdapter(
                this@MainActivity,
                android.R.layout.simple_spinner_dropdown_item,
                Presets.all.map { it.name }
            )
            setSelection(Presets.all.indexOfFirst { it.id == (existing?.service ?: "Muse") }.coerceAtLeast(0))
        }
        val emailInput = EditText(this).apply {
            hint = "Email label (just a label, no password)"
            setText(existing?.emailLabel ?: "")
        }
        val groupInput = EditText(this).apply {
            hint = "Group / category (your own, optional)"
            setText(existing?.group ?: "")
        }
        val urlInput = EditText(this).apply {
            hint = "Start URL, https://..."
            setText(existing?.startUrl ?: Presets.byId("Muse").url)
        }
        var firstSelection = true
        serviceSpinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                if (firstSelection) { firstSelection = false; return }
                val preset = Presets.all[position]
                if (preset.url.isNotEmpty()) urlInput.setText(preset.url)
                if (nameInput.text.isBlank() && preset.id != "custom") {
                    nameInput.setText("${preset.name} - ")
                }
            }
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        container.addView(nameInput)
        container.addView(serviceSpinner)
        container.addView(emailInput)
        container.addView(groupInput)
        container.addView(urlInput)

        AlertDialog.Builder(this)
            .setTitle(if (existing == null) "Add account" else "Edit account")
            .setView(container)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save") { _, _ ->
                val name = nameInput.text.toString().trim()
                val url = urlInput.text.toString().trim()
                val service = Presets.all[serviceSpinner.selectedItemPosition].id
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
                            group = groupInput.text.toString().trim(),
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
                        existing.group = groupInput.text.toString().trim()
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

    // ------------------------------------------------------- Drive sync

    private fun pickSyncFolder() {
        // Storage Access Framework: user picks the (separate) Google Drive
        // folder. No OAuth client secret; Drive app does the syncing.
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
            )
        }
        @Suppress("DEPRECATION")
        startActivityForResult(intent, REQUEST_SYNC_FOLDER)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_SYNC_FOLDER || resultCode != RESULT_OK) return
        val treeUri: Uri = data?.data ?: return
        try {
            DriveFolderSync.rememberFolder(this, store, treeUri)
            toast("Sync folder chosen. Syncing account list...")
            refreshList()
            runSync(showResult = true)
        } catch (e: Exception) {
            toast("Could not use that folder: ${e.message}")
        }
    }

    /** Background sync; silently skipped until a folder is chosen. */
    private fun runSync(showResult: Boolean) {
        if (store.syncFolderUri == null) {
            if (showResult) toast("Choose a Google Drive sync folder first.")
            return
        }
        Thread {
            try {
                val removedIds = DriveFolderSync.syncNow(this, store, accounts)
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

    private fun openAccount(account: Account) {
        currentAccount = account
        val session = sessions.getOrPut(account.id) {
            // contextId = account id is the isolation key: this account's
            // cookies/localStorage are partitioned from every other account.
            val settings = GeckoSessionSettings.Builder()
                .contextId(account.id)
                .build()
            GeckoSession(settings).apply {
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

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        when {
            browserScreen.visibility == View.VISIBLE && canGoBack -> currentSession()?.goBack()
            browserScreen.visibility == View.VISIBLE -> showList()
            else -> super.onBackPressed()
        }
    }

    override fun onDestroy() {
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

    private fun rounded(fill: Int, stroke: Int): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(10).toFloat()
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
        private const val REQUEST_SYNC_FOLDER = 4711
    }
}
