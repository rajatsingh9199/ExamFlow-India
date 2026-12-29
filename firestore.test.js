const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const OWNER_UID = "principal_alice";
const OTHER_UID = "principal_bob";
const SUPER_ADMIN_UID = "super_admin";
const SUPER_ADMIN_EMAIL = "rajatsingh7368@gmail.com";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

function sampleSchool(uid, now) {
  return {
    name: "Sunrise Public School",
    tagline: "Inspiring Young Minds",
    address: "Sector 14, Jaipur, Rajasthan",
    affiliationCode: "CBSE-1730412",
    board: "CBSE",
    academicSession: "2026-2027",
    passingPercent: 33,
    showRank: true,
    defaultLanguage: "EN",
    reportTemplate: "CLASSIC",
    subscriptionPlan: "TRIAL",
    subscriptionStatus: "TRIAL",
    ownerId: uid,
    memberUids: [uid],
    createdAt: now,
    updatedAt: now,
  };
}

test("Unauthenticated users cannot read or write schools or students", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  const now = new Date(Date.now() - 2000);
  await assertFails(db.collection("schools").where("memberUids", "array-contains", OWNER_UID).get());
  await assertFails(db.collection("schools").doc("school_1").set(sampleSchool(OWNER_UID, now)));
});

test("School owner can create school, students, marks, and cannot self-activate paid subscription", async () => {
  const aliceDb = testEnv.authenticatedContext(OWNER_UID, { email: "alice@school.in", email_verified: true }).firestore();
  const now = new Date(Date.now() - 5000);

  await assertSucceeds(aliceDb.collection("schools").doc("school_1").set(sampleSchool(OWNER_UID, now)));

  // Reject self-granted ACTIVE subscription on school create
  await assertFails(aliceDb.collection("schools").doc("school_2").set({
    ...sampleSchool(OWNER_UID, now),
    subscriptionPlan: "ANNUAL",
    subscriptionStatus: "ACTIVE",
  }));

  // Create student
  await assertSucceeds(
    aliceDb.collection("schools").doc("school_1").collection("students").doc("stu_1").set({
      admissionNumber: "SPS-2026-001",
      rollNumber: 1,
      fullName: "Aarav Sharma",
      fatherName: "Rajesh Sharma",
      motherName: "Priya Sharma",
      classId: "cls_5a",
      className: "Class V",
      section: "A",
      academicSession: "2026-2027",
      active: true,
      ownerId: OWNER_UID,
      memberUids: [OWNER_UID],
      createdAt: now,
      updatedAt: now,
    })
  );

  // Reject invalid marks exceeding maxMarks
  await assertFails(
    aliceDb.collection("schools").doc("school_1").collection("marks").doc("exam1_stu1_math").set({
      examId: "exam1",
      studentId: "stu1",
      classId: "cls_5a",
      subjectId: "math",
      subjectName: "Mathematics",
      theoryMarks: 110,
      practicalMarks: 0,
      obtainedMarks: 110,
      maxMarks: 100,
      passingMarks: 33,
      status: "PRESENT",
      ownerId: OWNER_UID,
      memberUids: [OWNER_UID],
      createdAt: now,
      updatedAt: now,
    })
  );

  // Valid marks succeed
  await assertSucceeds(
    aliceDb.collection("schools").doc("school_1").collection("marks").doc("exam1_stu1_math").set({
      examId: "exam1",
      studentId: "stu1",
      classId: "cls_5a",
      subjectId: "math",
      subjectName: "Mathematics",
      theoryMarks: 85,
      practicalMarks: 0,
      obtainedMarks: 85,
      maxMarks: 100,
      passingMarks: 33,
      status: "PRESENT",
      ownerId: OWNER_UID,
      memberUids: [OWNER_UID],
      createdAt: now,
      updatedAt: now,
    })
  );

  // Filtered list query succeeds; unfiltered fails
  await assertSucceeds(
    aliceDb.collection("schools").doc("school_1").collection("students")
      .where("memberUids", "array-contains", OWNER_UID).get()
  );
  await assertFails(
    aliceDb.collection("schools").doc("school_1").collection("students").get()
  );
});

test("Multi-school isolation blocks cross-school reads and writes", async () => {
  const now = new Date(Date.now() - 5000);
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("schools").doc("school_alice").set(sampleSchool(OWNER_UID, now));
    await ctx.firestore().collection("schools").doc("school_alice").collection("students").doc("stu_1").set({
      admissionNumber: "SPS-001",
      rollNumber: 1,
      fullName: "Diya Verma",
      fatherName: "Anil Verma",
      motherName: "Kavita Verma",
      classId: "cls_5a",
      className: "Class V",
      section: "A",
      academicSession: "2026-2027",
      active: true,
      ownerId: OWNER_UID,
      memberUids: [OWNER_UID],
      createdAt: now,
      updatedAt: now,
    });
  });

  const bobDb = testEnv.authenticatedContext(OTHER_UID, { email: "bob@otherschool.in", email_verified: true }).firestore();
  await assertFails(bobDb.collection("schools").doc("school_alice").get());
  await assertFails(bobDb.collection("schools").doc("school_alice").collection("students").doc("stu_1").get());
  await assertFails(bobDb.collection("schools").doc("school_alice").update({ name: "Hijacked School", updatedAt: now }));
});

test("Audit logs are append-only and cannot be modified or deleted", async () => {
  const aliceDb = testEnv.authenticatedContext(OWNER_UID, { email: "alice@school.in", email_verified: true }).firestore();
  const now = new Date(Date.now() - 2000);
  const logRef = aliceDb.collection("schools").doc("school_1").collection("audit_logs").doc("log_1");

  await assertSucceeds(logRef.set({
    action: "MARKS_SAVED",
    entityType: "MarkEntry",
    entityId: "exam1_stu1_math",
    summary: "Updated Mathematics marks to 85/100",
    actorUid: OWNER_UID,
    actorName: "Principal Alice",
    ownerId: OWNER_UID,
    memberUids: [OWNER_UID],
    createdAt: now,
  }));

  await assertFails(logRef.update({ summary: "Tampered" }));
  await assertFails(logRef.delete());
});

test("Only verified Super Admin can approve subscription requests", async () => {
  const now = new Date(Date.now() - 2000);
  const aliceDb = testEnv.authenticatedContext(OWNER_UID, { email: "alice@school.in", email_verified: true }).firestore();
  const spoofAdminDb = testEnv.authenticatedContext("spoof", { email: SUPER_ADMIN_EMAIL, email_verified: false }).firestore();
  const realAdminDb = testEnv.authenticatedContext(SUPER_ADMIN_UID, { email: SUPER_ADMIN_EMAIL, email_verified: true }).firestore();

  const subRef = aliceDb.collection("subscriptions").doc("sub_1");
  await assertSucceeds(subRef.set({
    schoolId: "school_1",
    schoolName: "Sunrise Public School",
    plan: "STANDARD",
    priceInr: 599,
    billingCycle: "Monthly",
    status: "PENDING",
    referenceNote: "UPI Ref 123456",
    ownerId: OWNER_UID,
    memberUids: [OWNER_UID],
    createdAt: now,
    updatedAt: now,
  }));

  // Owner cannot self-activate
  await assertFails(subRef.update({ status: "ACTIVE", updatedAt: new Date(Date.now() - 1000) }));
  // Unverified email spoof cannot activate
  await assertFails(spoofAdminDb.collection("subscriptions").doc("sub_1").update({ status: "ACTIVE", updatedAt: new Date(Date.now() - 1000) }));
  // Verified Super Admin can activate
  await assertSucceeds(realAdminDb.collection("subscriptions").doc("sub_1").update({ status: "ACTIVE", updatedAt: new Date(Date.now() - 1000) }));
});
