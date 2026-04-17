const express = require("express");
const router = express.Router();
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const db = require("../config/db");
require("dotenv").config();

// ================= REGISTER =================
router.post("/register", async (req, res) => {
  const { name, email, password, role } = req.body;

  // Validation
  if (!name || !email || !password || !role) {
    return res.status(400).json({ message: "All fields are required." });
  }

  if (!["student", "teacher"].includes(role)) {
    return res.status(400).json({ message: "Role must be student or teacher." });
  }

  try {
    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    const sql = "INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)";
    db.query(sql, [name, email, hashedPassword, role], (err, result) => {
      if (err) {
        console.log("DB ERROR:", err); // 🔥 debug
        if (err.code === "ER_DUP_ENTRY") {
          return res.status(400).json({ message: "Email already registered." });
        }
        return res.status(500).json({ message: "Database error." });
      }

      res.status(201).json({ message: "User registered successfully." });
    });

  } catch (err) {
    console.log("SERVER ERROR:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ================= LOGIN =================
router.post("/login", (req, res) => {
  const { email, password } = req.body;

  // Validation
  if (!email || !password) {
    return res.status(400).json({ message: "Email and password are required." });
  }

  const sql = "SELECT * FROM users WHERE email = ?";
  db.query(sql, [email], async (err, results) => {
    if (err) {
      console.log("DB ERROR:", err);
      return res.status(500).json({ message: "Database error." });
    }

    if (results.length === 0) {
      return res.status(401).json({ message: "User not found." });
    }

    const user = results[0];

    let isMatch = false;
    try {
      isMatch = await bcrypt.compare(password, user.password);
    } catch (_compareErr) {
      // Backward compatibility for any legacy plaintext passwords.
      isMatch = password === user.password;
    }

    if (!isMatch) {
      return res.status(401).json({ message: "Incorrect password." });
    }

    // Upgrade legacy plaintext password to bcrypt hash after successful login.
    if (password === user.password) {
      const upgradedHash = await bcrypt.hash(password, 10);
      db.query("UPDATE users SET password = ? WHERE id = ?", [upgradedHash, user.id], () => {});
    }

    // Generate token
    const token = jwt.sign(
      { id: user.id, name: user.name, role: user.role },
      process.env.JWT_SECRET || "secret",
      { expiresIn: "1d" }
    );

    res.json({
      message: "Login successful",
      token,
      user: {
        id: user.id,
        name: user.name,
        role: user.role,
      },
    });
  });
});

module.exports = router;