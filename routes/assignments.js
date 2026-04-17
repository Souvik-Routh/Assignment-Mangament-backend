const express = require("express");
const router = express.Router();
const db = require("../config/db");
const verifyToken = require("../middleware/authMiddleware");

const queryAsync = (sql, values = []) =>
  new Promise((resolve, reject) => {
    db.query(sql, values, (err, results) => {
      if (err) return reject(err);
      return resolve(results);
    });
  });

let assignmentSchemaChecked = false;

const ensureAssignmentSchema = async () => {
  if (assignmentSchemaChecked) return;

  try {
    const assignmentColumns = await queryAsync("SHOW COLUMNS FROM assignments");
    const assignmentColumnNames = assignmentColumns.map((column) => column.Field);
    if (!assignmentColumnNames.includes("team_id")) {
      await queryAsync("ALTER TABLE assignments ADD COLUMN team_id INT NULL");
    }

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

    assignmentSchemaChecked = true;
  } catch (err) {
    console.log("Could not ensure assignment schema:", err.message);
  }
};

const validateTeacherTeam = async (teamId, teacherId) => {
  if (!teamId) return true;
  const teams = await queryAsync("SELECT id FROM teams WHERE id = ? AND teacher_id = ?", [teamId, teacherId]);
  return teams.length > 0;
};

// GET assignments
router.get("/", verifyToken, async (req, res) => {
  await ensureAssignmentSchema();

  try {
    if (req.user.role === "teacher") {
      const teacherSql = `
        SELECT assignments.*, users.name AS teacher_name, teams.name AS team_name
        FROM assignments
        JOIN users ON assignments.created_by = users.id
        LEFT JOIN teams ON assignments.team_id = teams.id
        WHERE assignments.created_by = ?
        ORDER BY assignments.deadline ASC
      `;

      const results = await queryAsync(teacherSql, [req.user.id]);
      return res.json(results);
    }

    const studentSql = `
      SELECT assignments.*, users.name AS teacher_name, teams.name AS team_name
      FROM assignments
      JOIN users ON assignments.created_by = users.id
      LEFT JOIN teams ON assignments.team_id = teams.id
      LEFT JOIN team_members ON assignments.team_id = team_members.team_id AND team_members.student_id = ?
      WHERE assignments.team_id IS NULL OR team_members.student_id = ?
      ORDER BY assignments.deadline ASC
    `;

    const results = await queryAsync(studentSql, [req.user.id, req.user.id]);
    return res.json(results);
  } catch (err) {
    console.log("DB ERROR:", err);
    return res.status(500).json({ message: "Database error." });
  }
});

router.post("/", verifyToken, async (req, res) => {
  if (req.user.role !== "teacher") {
    return res.status(403).json({ message: "Only teachers can create assignments." });
  }

  const { title, description, deadline, team_id } = req.body;

  if (!title || !deadline) {
    return res.status(400).json({ message: "Title and deadline are required." });
  }

  await ensureAssignmentSchema();
  const parsedTeamId = team_id ? Number(team_id) : null;

  try {
    if (parsedTeamId) {
      const isValidTeam = await validateTeacherTeam(parsedTeamId, req.user.id);
      if (!isValidTeam) {
        return res.status(400).json({ message: "Invalid team selected." });
      }
    }

    const sql = `
      INSERT INTO assignments (title, description, deadline, created_by, team_id)
      VALUES (?, ?, ?, ?, ?)
    `;

    const result = await queryAsync(sql, [title, description || "", deadline, req.user.id, parsedTeamId]);
    return res.status(201).json({ message: "Assignment created successfully", id: result.insertId });
  } catch (err) {
    console.log("DB ERROR:", err);
    return res.status(500).json({ message: "Database error." });
  }
});

// PUT /assignments/:id - teacher can update own assignment
router.put("/:id", verifyToken, async (req, res) => {
  if (req.user.role !== "teacher") {
    return res.status(403).json({ message: "Only teachers can update assignments." });
  }

  const assignmentId = Number(req.params.id);
  const { title, description, deadline, team_id } = req.body;

  if (!title || !deadline) {
    return res.status(400).json({ message: "Title and deadline are required." });
  }

  await ensureAssignmentSchema();
  const parsedTeamId = team_id ? Number(team_id) : null;

  try {
    const findResults = await queryAsync("SELECT id, created_by FROM assignments WHERE id = ?", [assignmentId]);
    if (findResults.length === 0) return res.status(404).json({ message: "Assignment not found." });
    if (findResults[0].created_by !== req.user.id) {
      return res.status(403).json({ message: "You can update only your own assignments." });
    }

    if (parsedTeamId) {
      const isValidTeam = await validateTeacherTeam(parsedTeamId, req.user.id);
      if (!isValidTeam) {
        return res.status(400).json({ message: "Invalid team selected." });
      }
    }

    await queryAsync(
      `
      UPDATE assignments
      SET title = ?, description = ?, deadline = ?, team_id = ?
      WHERE id = ?
    `,
      [title, description || "", deadline, parsedTeamId, assignmentId]
    );

    return res.json({ message: "Assignment updated successfully." });
  } catch (err) {
    return res.status(500).json({ message: "Database error." });
  }
});

// DELETE /assignments/:id - teacher can delete own assignment
router.delete("/:id", verifyToken, async (req, res) => {
  if (req.user.role !== "teacher") {
    return res.status(403).json({ message: "Only teachers can delete assignments." });
  }

  const assignmentId = Number(req.params.id);

  try {
    const findResults = await queryAsync("SELECT id, created_by FROM assignments WHERE id = ?", [assignmentId]);
    if (findResults.length === 0) return res.status(404).json({ message: "Assignment not found." });
    if (findResults[0].created_by !== req.user.id) {
      return res.status(403).json({ message: "You can delete only your own assignments." });
    }

    await queryAsync("DELETE FROM submissions WHERE assignment_id = ?", [assignmentId]);
    await queryAsync("DELETE FROM assignments WHERE id = ?", [assignmentId]);

    return res.json({ message: "Assignment deleted successfully." });
  } catch (err) {
    return res.status(500).json({ message: "Database error." });
  }
});

module.exports = router;