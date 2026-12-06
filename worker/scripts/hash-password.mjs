import crypto from "node:crypto";

const password = process.argv[2];
if (!password) {
  console.error("Usage: node scripts/hash-password.mjs <password> [--pbkdf2 [iterations]]");
  process.exit(1);
}

if (process.argv.includes("--pbkdf2")) {
  const idx = process.argv.indexOf("--pbkdf2");
  const iterations = Number(process.argv[idx + 1] || 210000);
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(password, salt, iterations, 32, "sha256");
  console.log(`pbkdf2_sha256$${iterations}$${salt.toString("base64")}$${hash.toString("base64")}`);
} else {
  // 免费版 Workers 单次请求只有 10ms CPU；默认使用加盐 SHA-256。
  const salt = crypto.randomBytes(16);
  const hash = crypto.createHash("sha256").update(salt).update(password, "utf8").digest();
  console.log(`sha256$${salt.toString("base64")}$${hash.toString("base64")}`);
}
