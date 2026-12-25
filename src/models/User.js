import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      enum: ["user", "admin"],
      default: "user",
    },
    status: {
      type: String,
      enum: ["active", "disabled"],
      default: "active",
    },
    plan: {
      type: String,
      enum: ["free", "pro", "business"],
      default: "free",
    },
    activeWebsiteCount: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

export function toPublicUser(user) {
  return {
    id: String(user._id),
    email: user.email,
    role: user.role,
    status: user.status,
    plan: user.plan,
    activeWebsiteCount: user.activeWebsiteCount ?? 0,
    createdAt: user.createdAt,
  };
}

export const User = mongoose.models.User || mongoose.model("User", userSchema);
