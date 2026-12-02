import fs from 'node:fs';
import path from 'node:path';

const staticDir = path.resolve(process.cwd(), 'apps/web/.next/static');

if (!fs.existsSync(staticDir)) {
  console.error(`FAIL: ${staticDir} does not exist. Run npm run build first.`);
  process.exit(1);
}

const forbiddenPatterns = [
  /CADENCE_MASTER_KEY/,
  /CADENCE_SESSION_SECRET/,
  /CADENCE_SETUP_TOKEN/,
  /packages\/crypto/,
  /node-rs\/argon2/,
  /argon2id\$/,
  // Operator identifiers must never ship in client bundles (usernames / emails used for provisioning).
  /farzin312/i,
  /mara936/i,
  /farzinshifat@gmail\.com/i,
  /maramusat4us@gmail\.com/i,
];

const violations = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (/\.(js|mjs|css|json|txt)$/.test(entry.name)) {
      const content = fs.readFileSync(full, 'utf8');
      for (const re of forbiddenPatterns) {
        if (re.test(content)) {
          violations.push({ file: path.relative(process.cwd(), full), pattern: re.source });
        }
      }
    }
  }
}

walk(staticDir);

if (violations.length > 0) {
  console.error('FAIL: Secret/crypto markers detected in client static bundle:', violations);
  process.exit(1);
}

console.log(`PASS: Client bundle secret scan clean (${path.relative(process.cwd(), staticDir)}).`);
