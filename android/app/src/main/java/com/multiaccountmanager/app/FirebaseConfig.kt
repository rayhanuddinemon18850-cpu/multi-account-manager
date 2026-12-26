package com.multiaccountmanager.app

/**
 * ============================================================
 * TODO: fill in your Firebase project values here.
 * Firebase console -> Project settings -> Your apps -> Web app
 * (the same values as pc/src/firebase-config.js).
 *
 * The apiKey is a project identifier, not a secret: access is
 * controlled by Firebase Auth + Firestore security rules
 * (each user may only read/write users/{their-own-uid}).
 * Until real values are filled in, the app simply runs
 * local-only (Drive-folder sync still works) and the Firebase
 * box on the account list says sync is not set up yet.
 * ============================================================
 */
object FirebaseConfig {
    const val API_KEY = "AIzaSyCMCTq9Zkc_N5byvAmYEWKL6bQajZKLhJ0"
    const val PROJECT_ID = "multi-account-manager-503a4"
    const val AUTH_DOMAIN = "multi-account-manager-503a4.firebaseapp.com"

    val isConfigured: Boolean
        get() = API_KEY.isNotEmpty() && PROJECT_ID.isNotEmpty() &&
            !API_KEY.startsWith("TODO") && !PROJECT_ID.startsWith("TODO")
}
