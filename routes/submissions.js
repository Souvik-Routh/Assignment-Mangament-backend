const express = require("express");
const router = express.Router();
const db = require("../config/db");
const verifyToken = require("../middleware/authMiddleware");
const multer = require("multer");
const fs = require("fs");
const path = require("path");

const queryAsync = (sql, values = []) =>
  new Promise((resolve, reject) => {
    db.query(sql, values, (err, results) => {
      if (err) return reject(err);
      return resolve(results);
    });
  });

let evaluationColumnsChecked = false;

const ensureEvaluationColumns = async () => {
  if (evaluationColumnsChecked) return;

  try {
    const columns = await queryAsync("SHOW COLUMNS FROM submissions");
    const names = columns.map((column) => column.Field);
    const alterStatements = [];

    if (!names.includes("score")) {
      alterStatements.push("ADD COLUMN score INT NULL");
    }
    if (!names.includes("feedback")) {
      alterStatements.push("ADD COLUMN feedback TEXT NULL");
    }
    if (!names.includes("status")) {
      alterStatements.push("ADD COLUMN status VARCHAR(30) NULL");
    }
    if (!names.includes("evaluated_at")) {
      alterStatements.push("ADD COLUMN evaluated_at DATETIME NULL");
    }
    if (!names.includes("file_path")) {
      alterStatements.push("ADD COLUMN file_path VARCHAR(500) NULL");
    }
    if (!names.includes("original_file_name")) {
      alterStatements.push("ADD COLUMN original_file_name VARCHAR(255) NULL");
    }

    if (alterStatements.length > 0) {
      await queryAsync(`ALTER TABLE submissions ${alterStatements.join(", ")}`);
    }

    evaluationColumnsChecked = true;
  } catch (err) {
    console.log("Could not ensure evaluation columns:", err.message);
  }
};

const ensureTeamTables = async () => {
  await queryAsync(`
    CREATE TABLE IF NOT EXISTS teams (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      code VARCHAR(50) NOT NULL UNIQUE,
      teacher_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await queryAsync(`
    CREATE TABLE IF NOT EXISTS team_members (
      id INT AUTO_INCREMENT PRIMARY KEY,
      team_id INT NOT NULL,
      student_id INT NOT NULL,
      joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_team_student (team_id, student_id)
    )
  `);
};

const uploadsDir = path.join(__dirname, "..", "uploads", "submissions");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    const safeOriginal = file.originalname.replace(/\s+/g, "_");
    cb(null, `${timestamp}_${safeOriginal}`);
  },
});

const upload = multer({ storage });
const removeFileIfPresent = (filePath) => {
  if (!filePath) return;
  const absolutePath = path.join(__dirname, "..", filePath);
  if (fs.existsSync(absolutePath)) {
    fs.unlinkSync(absolutePath);
  }
};

const verifyStudentAssignmentAccess = async (assignmentId, studentId) => {
  const assignments = await queryAsync("SELECT id, team_id FROM assignments WHERE id = ?", [assignmentId]);
  if (assignments.length === 0) return { ok: false, message: "Assignment not found." };

  const assignment = assignments[0];
  if (!assignment.team_id) return { ok: true };

  await ensureTeamTables();
  const memberships = await queryAsync(
    "SELECT id FROM team_members WHERE team_id = ? AND student_id = ?",
    [assignment.team_id, studentId]
  );
  if (memberships.length === 0) {
    return { ok: false, message: "You are not a member of this assignment's team." };
  }
  return { ok: true };
};

// POST /submit - student creates submission
router.post("/", verifyToken, upload.single("file"), async (req, res) => {
  if (req.user.role !== "student") {
    return res.status(403).json({ message: "Only students can submit assignments." });
  }

  await ensureEvaluationColumns();
  const { assignment_id, content } = req.body;
  const uploadedFile = req.file;

  if (!assignment_id || (!content && !uploadedFile)) {
    if (uploadedFile) removeFileIfPresent(`uploads/submissions/${uploadedFile.filename}`);
    return res.status(400).json({ message: "Assignment ID and at least text or file answer are required." });
  }

  try {
    const access = await verifyStudentAssignmentAccess(Number(assignment_id), req.user.id);
    if (!access.ok) {
      if (uploadedFile) removeFileIfPresent(`uploads/submissions/${uploadedFile.filename}`);
      return res.status(403).json({ message: access.message });
    }

    const existing = await queryAsync(
      "SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?",
      [assignment_id, req.user.id]
    );
    if (existing.length > 0) {
      if (uploadedFile) removeFileIfPresent(`uploads/submissions/${uploadedFile.filename}`);
      return res.status(400).json({ message: "You have already submitted this assignment." });
    }

    await queryAsync(
      `
      INSERT INTO submissions (assignment_id, student_id, content, file_path, original_file_name)
      VALUES (?, ?, ?, ?, ?)
      `,
      [
        assignment_id,
        req.user.id,
        content || "",
        uploadedFile ? `uploads/submissions/${uploadedFile.filename}` : null,
        uploadedFile ? uploadedFile.originalname : null,
      ]
    );

    return res.status(201).json({ message: "Assignment submitted successfully." });
  } catch (_err) {
    if (uploadedFile) removeFileIfPresent(`uploads/submissions/${uploadedFile.filename}`);
    return res.status(500).json({ message: "Database error." });
  }
});

// GET /submit - teacher can view all submissions
router.get("/", verifyToken, async (req, res) => {
  if (req.user.role !== "teacher") {
    return res.status(403).json({ message: "Access denied." });
  }

  await ensureEvaluationColumns();

  const sql = `
    SELECT submissions.id, submissions.content, submissions.score, submissions.feedback, submissions.status,
           submissions.evaluated_at, submissions.file_path, submissions.original_file_name,
           users.name AS student_name,
           assignments.title AS assignment_title,
           teams.name AS team_name
    FROM submissions
    JOIN users ON submissions.student_id = users.id
    JOIN assignments ON submissions.assignment_id = assignments.id
    LEFT JOIN teams ON assignments.team_id = teams.id
    WHERE assignments.created_by = ?
    ORDER BY submissions.id DESC
  `;

  db.query(sql, [req.user.id], (err, results) => {
    if (err) return res.status(500).json({ message: "Database error." });
    res.json(results);
  });
});

// GET /submit/mine - student can view own submissions
router.get("/mine", verifyToken, async (req, res) => {
  if (req.user.role !== "student") {
    return res.status(403).json({ message: "Only students can access their submissions." });
  }

  await ensureEvaluationColumns();

  const sql = `
    SELECT submissions.id, submissions.assignment_id, submissions.content, submissions.score,
           submissions.feedback, submissions.status, submissions.evaluated_at, submissions.file_path,
           submissions.original_file_name, assignments.title AS assignment_title, assignments.deadline
    FROM submissions
    JOIN assignments ON submissions.assignment_id = assignments.id
    WHERE submissions.student_id = ?
    ORDER BY submissions.id DESC
  `;

  db.query(sql, [req.user.id], (err, results) => {
    if (err) return res.status(500).json({ message: "Database error." });
    return res.json(results);
  });
});

// PUT /submit/:id - student can edit own submission
router.put("/:id", verifyToken, upload.single("file"), async (req, res) => {
  if (req.user.role !== "student") {
    return res.status(403).json({ message: "Only students can update submissions." });
  }

  await ensureEvaluationColumns();
  const submissionId = Number(req.params.id);
  const { content } = req.body;
  const uploadedFile = req.file;

  if (!content && !uploadedFile) {
    if (uploadedFile) removeFileIfPresent(`uploads/submissions/${uploadedFile.filename}`);
    return res.status(400).json({ message: "Provide updated text or file." });
  }

  try {
    const findResults = await queryAsync(
      "SELECT id, student_id, file_path, original_file_name, content FROM submissions WHERE id = ?",
      [submissionId]
    );
    if (findResults.length === 0) {
      if (uploadedFile) removeFileIfPresent(`uploads/submissions/${uploadedFile.filename}`);
      return res.status(404).json({ message: "Submission not found." });
    }
    if (findResults[0].student_id !== req.user.id) {
      if (uploadedFile) removeFileIfPresent(`uploads/submissions/${uploadedFile.filename}`);
      return res.status(403).json({ message: "You can update only your own submissions." });
    }

    const oldFilePath = findResults[0].file_path;
    await queryAsync(
      `
      UPDATE submissions
      SET content = ?, file_path = ?, original_file_name = ?
      WHERE id = ?
      `,
      [
        content ?? findResults[0].content ?? "",
        uploadedFile ? `uploads/submissions/${uploadedFile.filename}` : oldFilePath,
        uploadedFile ? uploadedFile.originalname : findResults[0].original_file_name,
        submissionId,
      ]
    );

    if (uploadedFile && oldFilePath && oldFilePath !== `uploads/submissions/${uploadedFile.filename}`) {
      removeFileIfPresent(oldFilePath);
    }
    return res.json({ message: "Submission updated successfully." });
  } catch (_err) {
    if (uploadedFile) removeFileIfPresent(`uploads/submissions/${uploadedFile.filename}`);
    return res.status(500).json({ message: "Database error." });
  }
});

// DELETE /submit/:id - student can undo own submission
router.delete("/:id", verifyToken, async (req, res) => {
  if (req.user.role !== "student") {
    return res.status(403).json({ message: "Only students can delete submissions." });
  }

  const submissionId = Number(req.params.id);

  try {
    const findResults = await queryAsync("SELECT id, student_id, file_path FROM submissions WHERE id = ?", [
      submissionId,
    ]);
    if (findResults.length === 0) return res.status(404).json({ message: "Submission not found." });
    if (findResults[0].student_id !== req.user.id) {
      return res.status(403).json({ message: "You can delete only your own submissions." });
    }

    await queryAsync("DELETE FROM submissions WHERE id = ?", [submissionId]);
    removeFileIfPresent(findResults[0].file_path);
    return res.json({ message: "Submission deleted successfully." });
  } catch (_err) {
    return res.status(500).json({ message: "Database error." });
  }
});

// PUT /submit/:id/evaluate - teacher evaluates submission
router.put("/:id/evaluate", verifyToken, async (req, res) => {
  if (req.user.role !== "teacher") {
    return res.status(403).json({ message: "Only teachers can evaluate submissions." });
  }

  await ensureEvaluationColumns();

  const submissionId = Number(req.params.id);
  const { score, feedback, status } = req.body;

  if (score === undefined && !feedback && !status) {
    return res.status(400).json({ message: "Provide at least one field to evaluate." });
  }

  if (score !== undefined) {
    const parsedScore = Number(score);
    if (Number.isNaN(parsedScore) || parsedScore < 0 || parsedScore > 100) {
      return res.status(400).json({ message: "Score must be a number between 0 and 100." });
    }
  }

  const allowedStatuses = ["pending", "evaluated", "needs-resubmission"];
  if (status && !allowedStatuses.includes(status)) {
    return res.status(400).json({ message: "Invalid status value." });
  }

  const findSql = "SELECT id FROM submissions WHERE id = ?";
  db.query(findSql, [submissionId], (findErr, findResults) => {
    if (findErr) return res.status(500).json({ message: "Database error." });
    if (findResults.length === 0) return res.status(404).json({ message: "Submission not found." });

    const updateSql = `
      UPDATE submissions
      SET score = ?, feedback = ?, status = ?, evaluated_at = NOW()
      WHERE id = ?
    `;

    const safeStatus = status || "evaluated";
    db.query(updateSql, [score ?? null, feedback || null, safeStatus, submissionId], (updateErr) => {
      if (updateErr) return res.status(500).json({ message: "Database error." });
      return res.json({ message: "Submission evaluated successfully." });
    });
  });
});

module.exports = router;