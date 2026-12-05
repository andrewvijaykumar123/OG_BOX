/* OG Box backend configuration. Replace the placeholder values below with the
   web app config of your NEW Firebase project (Console > Project settings > Your apps).
   Keep Laural's Haven's project untouched. */
window.LH_FIREBASE = {
  apiKey: 'REPLACE_FIREBASE_API_KEY',
  authDomain: 'ogbox-cafe.firebaseapp.com',
  projectId: 'ogbox-cafe',
  storageBucket: 'ogbox-cafe.firebasestorage.app',
  messagingSenderId: 'REPLACE_SENDER_ID',
  appId: 'REPLACE_APP_ID'
};

// Background notifications (Web Push) through the OG Box relay Worker.
// key = public VAPID key (node tools/gen-vapid.mjs). url = the deployed Worker.
window.LH_PUSH = {
  key: 'BPkTVPeHKwB4JQOiak03LYuCaFuuibGCxReUUaXYV7fM7QmnWHFxbELNnpCnzTi1NQ4TJ-gLnilVYRw1tBLOLz4',
  url: 'https://ogbox.andrewvijaykumar123.workers.dev'
};