import { createRequire } from 'node:module';
import { resolve } from 'node:path';

/**
 * Firebase persona: storefront-shaped order traffic against an isolated `loadtest_orders` collection (never `orders`,
 * so no kitchen push or e-mail trigger fires). Needs FIREBASE_SERVICE_ACCOUNT and `npm ci` in admin/mailer.
 * Budget: FB_MAX_WRITES (default 1500) writes; reads are bounded by the VU think time.
 */
const COLLECTION = 'loadtest_orders';

export async function init() {
  const require = createRequire(resolve('admin/mailer/package.json'));
  const admin = require('firebase-admin');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  const db = admin.firestore();
  const col = db.collection(COLLECTION);
  const budget = Number(process.env.FB_MAX_WRITES ?? 1500);
  let writes = 0;

  return {
    async iterate(vu, measure) {
      if (writes + 3 <= budget) {
        const ref = col.doc(`lt-${vu.id}-${Date.now().toString(36)}`);
        await measure('firebase.write', () =>
          ref.set({ status: 'placed', items: [{ name: 'Masala Dosa', qty: 2 }], total: 24000, createdAt: Date.now(), vu: vu.id }),
        );
        await measure('firebase.read', () => ref.get());
        await measure('firebase.update', () => ref.update({ status: 'preparing' }));
        await measure('firebase.update', () => ref.update({ status: 'ready' }));
        writes += 3;
      }
      await measure('firebase.query', () => col.where('status', '==', 'placed').limit(20).get());
    },
    async cleanup() {
      // Removes everything this run (and any earlier aborted run) left in the isolated collection.
      let n = 0;
      for (;;) {
        const snap = await col.limit(400).get();
        if (snap.empty) break;
        const b = db.batch();
        snap.docs.forEach((d) => b.delete(d.ref));
        await b.commit();
        n += snap.size;
      }
      console.log(`firebase: removed ${n} ${COLLECTION} documents`);
    },
  };
}
