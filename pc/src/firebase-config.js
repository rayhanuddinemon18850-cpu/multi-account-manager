'use strict';

// ============================================================
// TODO: fill in your Firebase project values here.
// Firebase console -> Project settings -> Your apps -> Web app.
// The same two values go into the Android app:
//   android/app/src/main/java/com/multiaccountmanager/app/FirebaseConfig.kt
//
// The apiKey is a project identifier, not a secret: access is
// controlled by Firebase Auth + Firestore security rules
// (each user may only read/write users/{their-own-uid}).
// Until real values are filled in, the app simply runs local-only
// (Drive-folder sync still works) and the Firebase box in the
// sidebar says sync is not set up yet.
// ============================================================
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyCMCTq9Zkc_N5byvAmYEWKL6bQajZKLhJ0',
  projectId: 'multi-account-manager-503a4',
  authDomain: 'multi-account-manager-503a4.firebaseapp.com',
};

function isFirebaseConfigured(config) {
  const c = config || FIREBASE_CONFIG;
  return Boolean(c.apiKey && c.projectId)
    && !String(c.apiKey).startsWith('TODO')
    && !String(c.projectId).startsWith('TODO');
}

module.exports = { FIREBASE_CONFIG, isFirebaseConfigured };
