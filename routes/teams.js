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

let teamSchemaChecked = false;

const ensureTeamSchema = async () => {
  if (teamSchemaChecked) return;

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

  teamSchemaChecked = true;
};

router.post("/", verifyToken, async (req, res) => {
  if (req.user.role !== "teacher") {
    return res.status(403).json({ message: "Only teachers can create teams." });
  }

  const { name, code } = req.body;
  if (!name || !code) {
    return res.status(400).json({ message: "Team name and code are required." });
  }

  try {
    await ensureTeamSchema();
    await queryAsync("INSERT INTO teams (name, code, teacher_id) VALUES (?, ?, ?)", [
      name,
      code.trim().toUpperCase(),
      req.user.id,
    ]);
    return res.status(201).json({ message: "Team created successfully." });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(400).json({ message: "Team code already exists. Use a different code." });
    }
    return res.status(500).json({ message: "Database error." });
  }
});

router.get("/mine", verifyToken, async (req, res) => {
  try {
    await ensureTeamSchema();

    if (req.user.role === "teacher") {
      const teams = await queryAsync(
        "SELECT id, name, code, created_at FROM teams WHERE teacher_id = ? ORDER BY id DESC",
        [req.user.id]
      );

      if (teams.length === 0) return res.json([]);

      const members = await queryAsync(
        `
        SELECT tm.team_id, u.id AS student_id, u.name, u.email
        FROM team_members tm
        JOIN users u ON tm.student_id = u.id
        WHERE tm.team_id IN (?)
        ORDER BY u.name ASC
      `,
        [teams.map((team) => team.id)]
      );

      const membersByTeam = members.reduce((acc, member) => {
        if (!acc[member.team_id]) acc[member.team_id] = [];
        acc[member.team_id].push({
          id: member.student_id,
          name: member.name,
          email: member.email,
        });
        return acc;
      }, {});

      return res.json(
        teams.map((team) => ({
          ...team,
          members: membersByTeam[team.id] || [],
        }))
      );
    }

    const studentTeams = await queryAsync(
      `
      SELECT t.id, t.name, t.code, t.created_at, u.name AS teacher_name
      FROM team_members tm
      JOIN teams t ON tm.team_id = t.id
      JOIN users u ON t.teacher_id = u.id
      WHERE tm.student_id = ?
      ORDER BY tm.id DESC
    `,
      [req.user.id]
    );

    return res.json(studentTeams);
  } catch (err) {
    return res.status(500).json({ message: "Database error." });
  }
});

router.post("/join", verifyToken, async (req, res) => {
  if (req.user.role !== "student") {
    return res.status(403).json({ message: "Only students can join teams." });
  }

  const { code } = req.body;
  if (!code) {
    return res.status(400).json({ message: "Team code is required." });
  }

  try {
    await ensureTeamSchema();

    const normalizedCode = code.trim().toUpperCase();
    const teams = await queryAsync("SELECT id FROM teams WHERE code = ?", [normalizedCode]);
    if (teams.length === 0) {
      return res.status(404).json({ message: "Invalid team code." });
    }

    await queryAsync("INSERT INTO team_members (team_id, student_id) VALUES (?, ?)", [
      teams[0].id,
      req.user.id,
    ]);

    return res.json({ message: "Joined team successfully." });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(400).json({ message: "You are already a member of this team." });
    }
    return res.status(500).json({ message: "Database error." });
  }
});

module.exports = router;
