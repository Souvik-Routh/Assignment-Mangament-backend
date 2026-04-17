const jwt = require("jsonwebtoken");
require("dotenv").config();

const verifyToken = (req, res, next) => {
  try {
    const authHeader = req.headers["authorization"];

    if (!authHeader) {
      return res.status(401).json({ message: "No token provided" });
    }

    const token = authHeader.split(" ")[1];

    if (!token) {
      return res.status(401).json({ message: "Invalid token format" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET || "secret");

    req.user = decoded;
    next();

  } catch (err) {
    console.log("JWT ERROR:", err.message); // 🔥 VERY IMPORTANT
    return res.status(403).json({ message: "Invalid or expired token" });
  }
};

module.exports = verifyToken;