const User = require("../models/User");
const {
  sendWelcomeEmail,
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendPasswordSuccessEmail,
} = require("../utils/emailService");
const crypto = require("crypto");
const cloudinary = require("cloudinary").v2;

// @desc    Register a new user
// @route   POST /api/auth/signup
// @access  Public
exports.signup = async (req, res) => {
  try {
    const { name, email, password, phone, role } = req.body;

    // Security: Only traveler or company role can be created via public signup
    const userRole = (role === "company" || role === "traveler") ? role : "traveler";

    // Check if user already exists
    const userExists = await User.findOne({ where: { email } });
    if (userExists) {
      if (userExists.isVerified) {
        return res.status(400).json({
          success: false,
          message: "User already exists with this email",
        });
      }

      // Update basic info for unverified user
      userExists.name = name;
      userExists.password = password;
      userExists.phone = phone;
      userExists.role = userRole;

      // Auto-verify on signup to allow immediate sign-in
      userExists.isVerified = true;
      userExists.verificationToken = null;
      userExists.verificationTokenExpire = null;

      await userExists.save();

      // Attempt to send welcome email asynchronously (non-blocking)
      sendWelcomeEmail(userExists).catch((err) =>
        console.error("Welcome email error:", err.message)
      );

      // Generate token
      const token = userExists.generateToken();

      return res.status(200).json({
        success: true,
        message: "Account updated and activated successfully!",
        token,
        user: {
          id: userExists.id,
          name: userExists.name,
          email: userExists.email,
          role: userExists.role,
          isVerified: true,
        },
      });
    }

    // Create new user - auto-verified so drivers and travelers can sign in immediately
    const user = await User.create({
      name,
      email,
      password,
      phone,
      role: userRole,
      isVerified: true,
    });

    // Send welcome email asynchronously without blocking registration flow
    sendWelcomeEmail(user).catch((err) =>
      console.error("Welcome email error:", err.message)
    );

    // Generate token
    const token = user.generateToken();

    res.status(201).json({
      success: true,
      message: `${
        userRole === "company" ? "Driver / Transporter" : "User"
      } registered successfully!`,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        isVerified: true,
      },
    });
  } catch (error) {
    console.error("❌ Signup Error:", error);
    res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

// @desc    Verify email
// @route   POST /api/auth/verify-email
// @access  Public
exports.verifyEmail = async (req, res) => {
  try {
    const { token } = req.body;

    if (!token) {
      return res.status(400).json({
        success: false,
        message: "Invalid token",
      });
    }

    console.log(
      "🔍 Verifying email with token:",
      token.substring(0, 10) + "...",
    );

    // Hash token to compare with database
    const verificationToken = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const user = await User.findOne({
      where: {
        verificationToken,
      },
    });

    if (!user) {
      console.log("❌ Verification failed: No user found with this token.");
      return res.status(400).json({
        success: false,
        message: "Invalid token",
      });
    }

    // Check if token expired
    if (user.verificationTokenExpire < Date.now()) {
      return res.status(400).json({
        success: false,
        message: "Token expired",
      });
    }

    // Verify user
    user.isVerified = true;
    user.verificationToken = null;
    user.verificationTokenExpire = null;
    await user.save();

    // Send welcome email now if not sent before (optional)
    sendWelcomeEmail(user).catch((err) => {
      console.error("Failed to send welcome email:", err);
    });

    res.status(200).json({
      success: true,
      message: "Email verified successfully",
    });
  } catch (error) {
    console.error("Verify email error:", error);
    res.status(500).json({
      success: false,
      message: "Error verifying email",
      error: error.message,
    });
  }
};

// @desc    Resend verification email
// @route   POST /api/auth/resend-verification
// @access  Public
exports.resendVerification = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Please provide an email address",
      });
    }

    const user = await User.findOne({ where: { email } });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    if (user.isVerified) {
      return res.status(400).json({
        success: false,
        message: "Email is already verified",
      });
    }

    // Generate new Verification Token
    const verificationToken = crypto.randomBytes(20).toString("hex");
    user.verificationToken = crypto
      .createHash("sha256")
      .update(verificationToken)
      .digest("hex");
    // Token expires in 24 hours
    user.verificationTokenExpire = Date.now() + 24 * 60 * 60 * 1000;
    await user.save();

    try {
      const result = await sendVerificationEmail(user, verificationToken);

      if (!result.success) {
        // If email failed to send, return error
        return res.status(500).json({
          success: false,
          message: "Failed to send email",
          error: result.error,
        });
      }

      res.status(200).json({
        success: true,
        message: "Verification email resent successfully",
      });
    } catch (err) {
      console.error("Failed to send verification email:", err);
      res.status(500).json({
        success: false,
        message: "Failed to send email",
      });
    }
  } catch (error) {
    console.error("Resend verification error:", error);
    res.status(500).json({
      success: false,
      message: "Error resending verification email",
      error: error.message,
    });
  }
};

// @desc    Login user
// @route   POST /api/auth/login
// @access  Public
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Validate input
    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Please provide email and password",
      });
    }

    // Find user by email
    const user = await User.findOne({ where: { email } });
    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid credentials",
      });
    }

    // Check password
    const isPasswordMatch = await user.comparePassword(password);
    if (!isPasswordMatch) {
      return res.status(401).json({
        success: false,
        message: "Invalid credentials",
      });
    }

    // Auto-verify on login if user wasn't verified previously
    if (!user.isVerified) {
      user.isVerified = true;
      user.verificationToken = null;
      user.verificationTokenExpire = null;
      await user.save().catch((err) => console.error("Error auto-verifying user on login:", err.message));
    }

    // Generate token
    const token = user.generateToken();

    // Debug: Log user role
    console.log(`🔐 User logged in: ${user.email}, Role: ${user.role}`);

    res.status(200).json({
      success: true,
      message: "Login successful",
      token,
      user: {
        id: user.id,
        name: user.name,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar: user.avatar,
        isVerified: user.isVerified,
        title: user.title,
        gender: user.gender,
        dateOfBirth: user.dateOfBirth,
        address: user.address,
        city: user.city,
        // Company-specific fields
        businessRegNo: user.businessRegNo,
        taxId: user.taxId,
        description: user.description,
        founded: user.founded,
        vehicles: user.vehicles,
        routes: user.routes,
        bankDetails: user.bankDetails || {
          bankName: "",
          bankCode: "",
          accountNumber: "",
          accountName: "",
        },
        verificationStatus: user.verificationStatus,
        documents: user.documents || [],
        isOnline: user.isOnline,
        ridePreference: user.ridePreference,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    require('fs').appendFileSync('error.log', new Date().toISOString() + ': ' + error.message + '\n' + error.stack + '\n\n');
    res.status(500).json({
      success: false,
      message: "Error logging in",
      error: error.message,
    });
  }
};

// @desc    Get current user
// @route   GET /api/auth/me
// @access  Private
exports.getMe = async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id);

    res.status(200).json({
      success: true,
      user: {
        id: user.id,
        name: user.name,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar: user.avatar,
        isVerified: user.isVerified,
        title: user.title,
        gender: user.gender,
        dateOfBirth: user.dateOfBirth,
        address: user.address,
        city: user.city,
        // Company-specific fields
        businessRegNo: user.businessRegNo,
        taxId: user.taxId,
        description: user.description,
        founded: user.founded,
        vehicles: user.vehicles,
        routes: user.routes,
        bankDetails: user.bankDetails || {
          bankName: "",
          bankCode: "",
          accountNumber: "",
          accountName: "",
        },
        freightCapabilities: user.freightCapabilities || {},
        verificationStatus: user.verificationStatus,
        documents: user.documents || [],
        isOnline: user.isOnline,
        ridePreference: user.ridePreference,
      },
    });
    console.log("✅ getMe response sent. Documents field:", user.documents);
  } catch (error) {
    console.error("Get user error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching user",
      error: error.message,
    });
  }
};

// @desc    Update user profile
// @route   PUT /api/auth/profile
// @access  Private
exports.updateProfile = async (req, res) => {
  try {
    const {
      firstName,
      lastName,
      name,
      phone,
      title,
      gender,
      dateOfBirth,
      address,
      city,
      avatar,
      // Company fields
      businessRegNo,
      taxId,
      description,
      founded,
      vehicles,
      routes,
      bankDetails,
      freightCapabilities,
      isOnline,
      ridePreference,
    } = req.body;

    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Update common fields
    user.firstName = firstName !== undefined ? firstName : user.firstName;
    user.lastName = lastName !== undefined ? lastName : user.lastName;
    user.name = name !== undefined ? name : user.name;
    user.phone = phone !== undefined ? phone : user.phone;
    user.address = address !== undefined ? address : user.address;
    user.city = city !== undefined ? city : user.city;
    user.avatar = avatar !== undefined ? avatar : user.avatar;

    // Update traveler-specific fields
    if (user.role === "traveler" || user.role === "admin") {
      user.title = title !== undefined ? title : user.title;
      user.gender = gender || user.gender;
      user.dateOfBirth = dateOfBirth || user.dateOfBirth;
    }

    // Update company-specific fields
    if (user.role === "company") {
      user.businessRegNo = businessRegNo || user.businessRegNo;
      user.taxId = taxId || user.taxId;
      user.description = description || user.description;
      user.founded = founded || user.founded;
      user.vehicles = vehicles !== undefined ? vehicles : user.vehicles;
      user.routes = routes !== undefined ? routes : user.routes;
      if (freightCapabilities !== undefined)
        user.freightCapabilities = freightCapabilities;
      user.bankDetails = {
        ...user.bankDetails,
        bankName: bankDetails?.bankName || user.bankDetails?.bankName || "",
        bankCode: bankDetails?.bankCode || user.bankDetails?.bankCode || "",
        accountNumber:
          bankDetails?.accountNumber || user.bankDetails?.accountNumber || "",
        accountName:
          bankDetails?.accountName || user.bankDetails?.accountName || "",
        isBankVerified:
          bankDetails?.isVerified ??
          bankDetails?.isBankVerified ??
          user.bankDetails?.isBankVerified ??
          false,
        isVerified:
          bankDetails?.isVerified ??
          bankDetails?.isBankVerified ??
          user.bankDetails?.isBankVerified ??
          false,
        paystackRecipientCode:
          bankDetails?.recipientCode ||
          bankDetails?.paystackRecipientCode ||
          user.bankDetails?.paystackRecipientCode ||
          "",
      };
      if (isOnline !== undefined) user.isOnline = isOnline;
      if (ridePreference !== undefined) user.ridePreference = ridePreference;
    }

    await user.save();

    res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      user: {
        id: user.id,
        name: user.name,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar: user.avatar,
        address: user.address,
        avatar: user.avatar,
        address: user.address,
        city: user.city,
        state: user.state,
        // Traveler fields
        // Traveler fields
        title: user.title,
        gender: user.gender,
        dateOfBirth: user.dateOfBirth,
        // Company fields
        businessRegNo: user.businessRegNo,
        taxId: user.taxId,
        description: user.description,
        founded: user.founded,
        vehicles: user.vehicles,
        routes: user.routes,
        bankDetails: user.bankDetails || {
          bankName: "",
          bankCode: "",
          accountNumber: "",
          accountName: "",
        },
        freightCapabilities: user.freightCapabilities || {},
        verificationStatus: user.verificationStatus,
      },
    });
  } catch (error) {
    console.error("Update profile error:", error);
    res.status(500).json({
      success: false,
      message: "Error updating profile",
      error: error.message,
    });
  }
};

// @desc    Change password
// @route   PUT /api/auth/change-password
// @access  Private
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    // Validate input
    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: "Please provide current and new password",
      });
    }

    // Get user with password
    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Check current password
    const isPasswordMatch = await user.comparePassword(currentPassword);
    if (!isPasswordMatch) {
      return res.status(401).json({
        success: false,
        message: "Current password is incorrect",
      });
    }

    // Update password
    user.password = newPassword;
    await user.save();

    res.status(200).json({
      success: true,
      message: "Password changed successfully",
    });
  } catch (error) {
    console.error("Change password error:", error);
    res.status(500).json({
      success: false,
      message: "Error changing password",
      error: error.message,
    });
  }
};

// @desc    Upload document
// @route   POST /api/auth/upload-document
// @access  Private (Company only)
exports.uploadDocument = async (req, res) => {
  try {
    const { documentType } = req.body;

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No file uploaded",
      });
    }

    if (!documentType) {
      return res.status(400).json({
        success: false,
        message: "Document type is required",
      });
    }

    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Create document object
    const document = {
      type: documentType,
      name: req.file.originalname,
      url: req.file.path, // Cloudinary secure URL
      public_id: req.file.filename, // Cloudinary public_id
      uploadedAt: new Date(),
    };

    // Get existing documents or initialize empty array
    const documents = user.documents || [];

    // Remove existing document of same type (replace)
    const filteredDocs = documents.filter((doc) => doc.type !== documentType);

    // Add new document
    filteredDocs.push(document);

    // Update user
    await user.update({ documents: filteredDocs });

    res.status(200).json({
      success: true,
      message: "Document uploaded successfully",
      document: document,
    });
  } catch (error) {
    console.error("Upload document error:", error);
    res.status(500).json({
      success: false,
      message: "Error uploading document",
      error: error.message,
    });
  }
};

// @desc    Delete document
// @route   DELETE /api/auth/documents/:type
// @access  Private (Company only)
exports.deleteDocument = async (req, res) => {
  try {
    const { type } = req.params;

    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Get existing documents
    const documents = user.documents || [];

    // Find document to delete
    const docToDelete = documents.find((doc) => doc.type === type);

    if (docToDelete) {
      if (docToDelete.public_id) {
        // Delete from Cloudinary
        await cloudinary.uploader.destroy(docToDelete.public_id);
      } else {
        // Fallback for older local files
        const fs = require("fs");
        const path = require("path");
        const filePath = path.join(__dirname, "../../", docToDelete.url);

        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      }
    }

    // Remove from array
    const filteredDocs = documents.filter((doc) => doc.type !== type);

    // Update user
    await user.update({ documents: filteredDocs });

    res.status(200).json({
      success: true,
      message: "Document deleted successfully",
    });
  } catch (error) {
    console.error("Delete document error:", error);
    res.status(500).json({
      success: false,
      message: "Error deleting document",
      error: error.message,
    });
  }
};

// @desc    Forgot Password
// @route   POST /api/auth/forgot-password
// @access  Public
exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Please provide an email address",
      });
    }

    const user = await User.findOne({ where: { email } });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found with that email",
      });
    }

    // Generate Reset Token
    const resetToken = crypto.randomBytes(20).toString("hex");

    // Hash and set to resetPasswordToken field
    user.resetPasswordToken = crypto
      .createHash("sha256")
      .update(resetToken)
      .digest("hex");

    // Set expire (1 hour)
    user.resetPasswordExpire = Date.now() + 60 * 60 * 1000;

    await user.save();

    // Create reset url (fallback to live production domain if CLIENT_URL is not set)
    const frontendUrl = process.env.CLIENT_URL || "https://www.vadtrans.com";
    const resetUrl = `${frontendUrl.replace(/\/+$/, "")}/reset-password/${resetToken}`;

    try {
      await sendPasswordResetEmail(user, resetUrl);

      res.status(200).json({
        success: true,
        message: "Email sent",
      });
    } catch (err) {
      console.error("Email send failed:", err);
      user.resetPasswordToken = null;
      user.resetPasswordExpire = null;
      await user.save();

      return res.status(500).json({
        success: false,
        message: "Email could not be sent",
      });
    }
  } catch (error) {
    console.error("Forgot password error:", error);
    res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

// @desc    Reset Password
// @route   POST /api/auth/reset-password/:token
// @access  Public
exports.resetPassword = async (req, res) => {
  try {
    const { password } = req.body;
    const { token } = req.params;

    // Get hashed token
    const resetPasswordToken = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const user = await User.findOne({
      where: {
        resetPasswordToken,
      },
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: "Invalid token",
      });
    }

    // Check expiration manually (important for SQLite/Sequelize)
    if (user.resetPasswordExpire < Date.now()) {
      return res.status(400).json({
        success: false,
        message: "Token expired",
      });
    }

    // Set new password
    user.password = password;
    user.resetPasswordToken = null;
    user.resetPasswordExpire = null;

    await user.save();

    // Send confirmation email
    try {
      await sendPasswordSuccessEmail(user);
    } catch (err) {
      console.error("Confirmation email failed:", err);
    }

    res.status(200).json({
      success: true,
      message: "Password updated successfully",
    });
  } catch (error) {
    console.error("Reset password error:", error);
    res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

// @desc    Subscribe to push notifications
// @route   POST /api/auth/push-subscribe
// @access  Private
exports.subscribeToPush = async (req, res) => {
  try {
    const { subscription } = req.body;
    
    if (!subscription) {
      return res.status(400).json({ success: false, message: "Subscription object is required" });
    }

    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    user.pushSubscription = subscription;
    await user.save();

    res.status(200).json({ success: true, message: "Push subscription saved successfully" });
  } catch (error) {
    console.error("Push subscribe error:", error);
    res.status(500).json({ success: false, message: "Error saving subscription", error: error.message });
  }
};
