import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hashPassword } from '../src/console/auth.js';
import { newTotpSecret } from '../src/iam/mfa.js';

/**
 * Builds the value of the CONSOLE_ADMIN Worker secret for the Ayini super-admin (salted PBKDF2 hash, never the password).
 *   AYINI_USER=cornerstoneadmin AYINI_PASSWORD=... node scripts/console-admin.js [--mfa] [--out secret.json]
 * Then: npx wrangler secret put CONSOLE_ADMIN < secret.json   (and delete secret.json)
 */
const user = process.env.AYINI_USER ?? 'cornerstoneadmin';
const password = process.env.AYINI_PASSWORD;
if (!password || password.length < 12) {
  console.error('Set AYINI_PASSWORD (at least 12 characters) in the environment. It is hashed and never written out.');
  process.exit(2);
}
const { salt, hash, iter } = await hashPassword(password);
const secret = { u: user, salt, hash, iter };
if (process.argv.includes('--mfa')) {
  secret.totp = newTotpSecret();
  console.error(`TOTP secret (add to an authenticator app): ${secret.totp}`);
  console.error(`otpauth://totp/Ayini:${user}?secret=${secret.totp}&issuer=Ayini`);
}
const json = JSON.stringify(secret);
const out = process.argv.indexOf('--out');
if (out > 0) {
  writeFileSync(resolve(process.argv[out + 1]), json);
  console.error(`written to ${process.argv[out + 1]}`);
} else console.log(json);
