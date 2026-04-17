const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
require("dotenv").config();

const app = express();

// Middleware
app.use(cors());
app.use(express.json());

const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use("/uploads", express.static(uploadsDir));

// Import Routes
const submissionRoutes = require("./routes/submissions");
const teamRoutes = require("./routes/teams");

// Use Routes
const authRoutes = require("./routes/auth");
app.use("/", authRoutes);

console.log("AUTH ROUTES:", authRoutes);

const assignmentRoutes = require("./routes/assignments");
app.use("/assignments", assignmentRoutes);
app.use("/teams", teamRoutes);

app.use("/submit", submissionRoutes);

// Default route
app.get("/", (req, res) => {
  res.json({ message: "Assignment Management API is running." });
});

// Start Server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});