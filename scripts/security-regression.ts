// Isolated test database: remove connection configuration before the app connects.
for (const key of Object.keys(process.env)) {
  if (/^(SQL_|NETLIFY|DATABASE_URL$|NEON_DATABASE_URL$|POSTGRES_URL)/.test(key)) delete process.env[key];
}
import {
  handleApi,
  verifyPassword,
  hashPassword,
  SEED_USERS,
  SESSION_COOKIE,
  type ApiRequest,
} from "../server/api.ts";
import { checkDatabase, getDb } from "../db/index.ts";
import { users } from "../db/schema.ts";

let passed = 0;
let failed = 0;

function assert(description: string, condition: boolean, detail?: unknown) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${description}`);
  } else {
    failed++;
    console.log(`  ✗ FAIL: ${description}`);
    if (detail !== undefined) console.error("    Detail:", detail);
  }
}

const call = (
  method: string,
  path: string,
  body?: unknown,
  cookies: Record<string, string> = {},
) => handleApi({ method, path, query: {}, body, cookies } as ApiRequest);

const ADMIN_PASSWORD = "Regression-Admin-1";
const AGENT_PASSWORD = "Regression-Agent-1";

async function runRegressionTests() {
  const dbHealth = await checkDatabase();
  if (!dbHealth.isTemporary) throw new Error("Refusing to run against a persistent database.");
  await (await getDb()).insert(users).values([
    { username: "admin", fullName: "Test Admin", role: "CEO", passwordHash: hashPassword(ADMIN_PASSWORD) },
    { username: "agent1", fullName: "Test Agent", role: "AGENT", passwordHash: hashPassword(AGENT_PASSWORD) },
  ]);

  console.log("\n=== 1. PASSWORD VERIFICATION UNIT TESTS ===");

  // Create hash for user A
  const passwordA = "AlphaSecure@2026";
  const hashA = hashPassword(passwordA);

  assert("Correct password verifies against its own hash", verifyPassword(passwordA, hashA) === true);
  assert("Wrong password fails against hash", verifyPassword("WrongPassword123!", hashA) === false);
  assert("Empty password fails", verifyPassword("", hashA) === false);
  assert("Malformed hash fails", verifyPassword(passwordA, "malformed_salt_only") === false);

  // CRITICAL REGRESSION: Verify every seed user password against a different user's hash
  console.log("\n=== 2. SEED PASSWORD BYPASS PREVENTION ===");
  const targetHash = hashPassword("SpecificTargetPassword@999!");

  for (const seed of SEED_USERS) {
    const bypassResult = verifyPassword(seed.password, targetHash);
    assert(
      `Seed password for '${seed.username}' fails against a different stored hash`,
      bypassResult === false
    );
  }

  console.log("\n=== 3. RESET-PASSWORD AUTHENTICATION GUARD ===");
  // Unauthenticated reset-password
  const unauthReset = await call("POST", "auth/reset-password", {
    username: "agent1",
    newPassword: "NewPass123456!",
  });
  assert(
    "Unauthenticated reset-password returns 403 Forbidden",
    unauthReset.status === 403,
    unauthReset.body
  );

  // Authenticate as a regular agent (non-admin)
  const agentLogin = await call("POST", "auth/login", {
    username: "agent1",
    password: AGENT_PASSWORD,
  });
  assert("Agent can sign in", agentLogin.status === 200);
  const agentReset = await call(
    "POST",
    "auth/reset-password",
    { username: "admin", newPassword: "HackedAdminPass123!" },
    { [SESSION_COOKIE]: agentLogin.cookie!.value }
  );
  assert("Non-admin (AGENT) user cannot reset password (returns 403)", agentReset.status === 403, agentReset.body);

  console.log("\n=== 4. CHANGE-PASSWORD CURRENT PASSWORD VERIFICATION ===");
  // Sign in as admin
  const adminLogin = await call("POST", "auth/login", { username: "admin", password: ADMIN_PASSWORD });
  assert("Admin can sign in", adminLogin.status === 200);
  const adminCookie = { [SESSION_COOKIE]: adminLogin.cookie!.value };

  // Attempt change-password with wrong current password
  const wrongCurrentChange = await call(
    "POST",
    "auth/change-password",
    { currentPassword: "CompletelyWrongPassword!", newPassword: "NextPass!2026" },
    adminCookie
  );
  assert(
    "change-password rejects incorrect current password with 401",
    wrongCurrentChange.status === 401,
    wrongCurrentChange.body
  );

  // Attempt change-password with empty current password
  const emptyCurrentChange = await call(
    "POST",
    "auth/change-password",
    { currentPassword: "", newPassword: "NextPass!2026" },
    adminCookie
  );
  assert(
    "change-password rejects empty current password with 401",
    emptyCurrentChange.status === 401,
    emptyCurrentChange.body
  );

  console.log("\n=== 5. AI ROUTES SESSION & ROLE GUARD ===");
  // Unauthenticated call to AI route
  const unauthAiVoa = await call("POST", "ai/draft-voa", { touristName: "Test Tourist" });
  assert("Unauthenticated AI draft-voa call is rejected with 401", unauthAiVoa.status === 401, unauthAiVoa.body);

  const unauthAiOcr = await call("POST", "ai/ocr-passport", { imageBase64: "invalid_data" });
  assert("Unauthenticated AI ocr-passport call is rejected with 401", unauthAiOcr.status === 401, unauthAiOcr.body);

  console.log("\n=== 6. PASSPORT OCR ZERO-FABRICATION VERIFICATION ===");
  // Authenticated call with failed/empty scan
  const failedOcr = await call(
    "POST",
    "ai/ocr-passport",
    { imageBase64: "data:image/jpeg;base64,ZmFrZV9jb3JydXB0X2RhdGE=" },
    adminCookie
  );
  assert("Authenticated OCR on failed scan returns 200 with success: false", failedOcr.status === 200 && failedOcr.body?.success === false, failedOcr.body);
  assert("OCR extraction flag is false", failedOcr.body?.extracted === false);

  const ocrData = failedOcr.body?.data || {};
  assert("Passport number is EMPTY (no randomDocNo)", ocrData.passportNumber === "");
  assert("Nationality is EMPTY (no fake British)", ocrData.nationality === "");
  assert("Date of birth is EMPTY (no fake 1988-05-22)", ocrData.dateOfBirth === "" && ocrData.dob === "");
  assert("Full name is EMPTY", ocrData.fullName === "");
  assert("Medical notes is EMPTY (no fake clearance)", ocrData.medicalNotes === "");
  assert("Confidence score is 0 (not fake 98%)", ocrData.confidenceScore === 0);

  console.log("\n=== 7. GOOGLE SIGN-IN REMOVAL & OWNER ACCESS CONTROL ===");
  // Google/Firebase login endpoint must be disabled
  const firebaseLoginDisabled = await call("POST", "auth/firebase-login", {});
  assert("Firebase Google login endpoint is disabled (returns 404)", firebaseLoginDisabled.status === 404, firebaseLoginDisabled.body);

  // A published starter password never works, even if it is what is stored.
  await (await getDb()).insert(users).values({
    username: "legacy", fullName: "Legacy", role: "CEO", passwordHash: hashPassword(SEED_USERS[0].password),
  });
  const seedLogin = await call("POST", "auth/login", { username: "legacy", password: SEED_USERS[0].password });
  assert("Published starter password is refused", seedLogin.status === 401, seedLogin.body);

  console.log(`\n===========================================`);
  console.log(`REGRESSION RESULTS: ${passed} passed, ${failed} failed`);
  console.log(`===========================================\n`);

  process.exit(failed === 0 ? 0 : 1);
}

runRegressionTests().catch((err) => {
  console.error("Regression test error:", err);
  process.exit(1);
});
