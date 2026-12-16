import { publicLeaderboardName, syncLeaderboardNameAfterProfileEdit } from "../../../../shared/leaderboard/publicName";
import { v4 } from "uuid";
import { queueAdminAlert } from "../../../../shared/admin-alerts/outbox";
import { helperFunctions, endpointCallsUtilities } from "../../utilities/index";
// import Users from "../../models/users.models";
import axios from "axios";
import usersRepositories from "../../repositories/userRepositories/users.repositories";
import {
  responseUtilities,
  errorUtilities,
} from "../../../../shared/utilities";
import {
  SpecialCodeMessage,
  StatusCodes,
} from "../../../../shared/statusCodes/statusCodes.responses";
import { GeneralResponses } from "../../responses/generalResponses/general.responses";
import { OtpResponses } from "../../responses/otpResponses/otp.responses";
import userRepositories from "../../repositories/userRepositories/users.repositories";
import otpRepositories from "../../repositories/otpRepositories/otp.repositories";
import config from "../../../../config/config";
import Users from "../../../../shared/entities/user-service-entities/users/users.entities";
import Otp from "../../../../shared/entities/user-service-entities/otp/otp.entities";
import { Op } from "sequelize";
import { createHash, randomUUID } from "crypto";
import {
  UserAttributes,
  UserRoles,
  RegisterMethods,
  OtpNotificationType,
  OtpAttributes,
} from "../../../../shared/databaseTypes/user-service-types";
// import UserLeaderboard from "../../../../shared/entities/user-service-entities/leaderboard/leaderboard.entities";
import UserLeaderboard from "../../../../shared/entities/user-service-entities/leaderboard/leaderboard.entities";
import UserLessons from "../../../../shared/entities/lesson-service-entities/userLesson/user-lesson";
import Lessons from "../../../../shared/entities/lesson-service-entities/lesson/lesson";
import userNotificationsRepositories from "../../../../shared/repositories/userNotification.repositories";
import { NotificationFrequency } from "../../../../shared/entities/user-service-entities/userNotificationSettings/userNotificationSettings.entities";
const registerUserService = errorUtilities.withServiceErrorHandling(
  async (registerPayload: UserAttributes) => {
    const { firstName, lastName, email, password, role, timeZone } =
      registerPayload;

    const userExists = await usersRepositories.getOne({ email: email }, [
      "id",
      "email",
    ]);

    if (userExists) {
      throw errorUtilities.createError(
        GeneralResponses.EMAIL_EXISTS_LOGIN,
        StatusCodes.BadRequest,
      );
    }

    const newPassword = await helperFunctions.hashPassword(password);

    const createUserPayload = {
      id: v4(),
      firstName: firstName,
      lastName: lastName,
      email: email,
      password: newPassword,
      //isVerified: role && role === UserRoles.ADMIN ? true : false,
      isVerified: false,
      isActive: true,
      isBlocked: false,
      timeZone,
      noOfSubscriptions: 0,
      isFirstTimeLogin: true,
      //role: role ?? UserRoles.USER,
      role: UserRoles.USER,
      registerMethod: RegisterMethods.EMAIL,
    };

    const newUser = await usersRepositories.create(createUserPayload);

    const now = new Date();

    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);

    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - now.getDay());
    weekStart.setHours(0, 0, 0, 0);

    const createLeaderBoard = await UserLeaderboard.create({
      id: v4(),
      userId: createUserPayload.id,
      username: `${createUserPayload.firstName} ${createUserPayload.lastName}`,
      dailyScore: 0,
      weeklyScore: 0,
      allTimeScore: 0,
      quizzesCompleted: 0,
      quizzesCorrect: 0,
      dailyWordsListened: 0,
      weekStartDate: weekStart,
      dayStartDate: dayStart,
      lastUpdated: now,
      lastUpdatedDate: dayStart,
      lastUpdatedWeek: weekStart,
    });

    if (!newUser) {
      throw errorUtilities.createError(
        GeneralResponses.PROCESS_UNSSUCCESSFUL,
        StatusCodes.InternalServerError,
      );
    }

    await userNotificationsRepositories.create({
      id: v4(),
      userId: createUserPayload.id,
      frequency: NotificationFrequency.NEVER,
      lastNotificationDate: now,
      nextNotificationDate: null,
      sentTemplates: [],
      dailyReminders: false,
      weeklyReminders: false,
      biWeeklyReminders: false,
      noNotificationsAndReminders: false,
    });

    if (createUserPayload.role === UserRoles.USER) {
      const otp = helperFunctions.generateOtp(6);

      const hashedOtp = await helperFunctions.hashPassword(otp);

      const otpData = {
        id: v4(),
        userId: createUserPayload.id,
        otp: hashedOtp,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        isUsed: false,
        notificationType: OtpNotificationType.EMAIL,
        attempts: 0,
        verifiedAt: null,
      };

      const otpCreated = await otpRepositories.create(otpData);
      if (!otpCreated) {
        console.error("ERROR====> OTP CREATION FAILED:", otpCreated);
      }

      const emailData = {
        email: createUserPayload.email,
        otp: otp,
        firstName: createUserPayload.firstName,
      };

      const emailPayload = {
        url: `${config.NOTIFICATION_SERVICE_ROUTE}/auth-notification/welcome-otp`,
        emailData,
      };

      endpointCallsUtilities
        .processEmailsInBackground(emailPayload)
        .catch((error) => {
          console.error(
            `Background email processing failed for ${createUserPayload.email}:`,
            error.message,
          );
        });
    }

    return responseUtilities.handleServicesResponse(
      StatusCodes.Created,
      //role && role === UserRoles.ADMIN
       // ? GeneralResponses.ADMIN_REGISTRATION_SUCCESSFUL
        //: GeneralResponses.USER_REGSTRATION_SUCCESSFUL,
    GeneralResponses.USER_REGSTRATION_SUCCESSFUL,
    createUserPayload.email,
    );
  },
);

const verifyUserAccountService = errorUtilities.withServiceErrorHandling(
  async (email: string, otp: string) => {
    const sequelize = Users.sequelize;
    if (!sequelize) throw new Error("Database unavailable");
    const result = await sequelize.transaction(async (transaction) => {
      const user = await Users.findOne({ where: { email }, transaction, lock: transaction.LOCK.UPDATE });
      if (!user) throw errorUtilities.createError(GeneralResponses.USER_NOT_FOUND, StatusCodes.NotFound);
      if (!user.isActive) throw errorUtilities.createError(GeneralResponses.INACTIVE_ACCOUNT, StatusCodes.Forbidden);
      if (user.isBlocked) throw errorUtilities.createError(GeneralResponses.BLOCKED_ACCOUNT, StatusCodes.Forbidden);
      if (user.registerMethod !== RegisterMethods.EMAIL || user.role !== UserRoles.USER) throw errorUtilities.createError(GeneralResponses.INVALID_CREDENTIALS, StatusCodes.Forbidden);
      if (user.isVerified) throw errorUtilities.createError(GeneralResponses.ALREADY_VERIFIED_ACCOUNT, StatusCodes.BadRequest);
      const otpData = await Otp.findOne({
        where: { userId: user.id, isUsed: false, notificationType: OtpNotificationType.EMAIL },
        order: [["createdAt", "DESC"]], transaction, lock: transaction.LOCK.UPDATE,
      });
      if (!otpData) throw errorUtilities.createError(OtpResponses.INVALID_OTP, StatusCodes.NotFound);
      if (typeof otpData.attempts !== "number" || otpData.attempts >= 4) throw errorUtilities.createError(OtpResponses.OTP_EXCEEDED_ATTEMPTS, StatusCodes.Forbidden);
      if (!(await helperFunctions.comparePasswords(otp, otpData.otp))) {
        await otpData.update({ attempts: otpData.attempts + 1 }, { transaction });
        return { error: OtpResponses.INVALID_OTP };
      }
      if (otpData.expiresAt < new Date()) {
        await otpData.update({ isUsed: true }, { transaction });
        return { error: OtpResponses.OTP_EXPIRED };
      }
      const now = new Date();
      const [consumed] = await Otp.update({ isUsed: true, verifiedAt: now }, {
        where: { id: otpData.id, isUsed: false, expiresAt: { [Op.gt]: now }, attempts: { [Op.lt]: 4 } }, transaction,
      });
      if (consumed !== 1) throw errorUtilities.createError(OtpResponses.INVALID_OTP, StatusCodes.Unauthorized);
      const claims = { userId: user.id, email: user.email, role: user.role };
      const token = helperFunctions.generateToken({ data: claims, expires: "2h" });
      const refreshToken = helperFunctions.generateToken({ data: { ...claims, stayLoggedIn: false, jti: randomUUID() }, expires: "30d" });
      await user.update({ isVerified: true, verifiedAt: now, refreshToken }, { transaction });
      const details: Record<string, any> = await usersRepositories.extractUserDetails(user);
      details.languageId = config.YORUBA_LANGUAGE_ID!;
      return { session: { email: user.email, role: user.role, token, refreshToken, user: details }, userId: user.id };
    });
    if (result.error) throw errorUtilities.createError(result.error, StatusCodes.Unauthorized);
    if (!result.session || !result.userId) throw new Error("Verification session unavailable");
    await queueAdminAlert("registration", result.userId);
    return responseUtilities.handleServicesResponse(StatusCodes.OK, "Account verified successfully. Welcome to Zabbot", result.session);
  },
);

const resendVerificationOtpService = errorUtilities.withServiceErrorHandling(
  async (email: string) => {
    const user = await usersRepositories.getOne({ email: email }, [
      "id",
      "email",
      "role",
      "firstName",
      "isVerified",
    ]);

    if (!user) {
      throw errorUtilities.createError(
        GeneralResponses.USER_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }

    if (user.isVerified) {
      throw errorUtilities.createError(
        GeneralResponses.ALREADY_VERIFIED_ACCOUNT,
        StatusCodes.BadRequest,
      );
    }

    const otp = helperFunctions.generateOtp(6);

    const hashedOtp = await helperFunctions.hashPassword(otp);

    const otpData = {
      id: v4(),
      userId: user.id,
      otp: hashedOtp,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      isUsed: false,
      notificationType: OtpNotificationType.EMAIL,
      attempts: 0,
      verifiedAt: null,
    };

    const otpCreated = await otpRepositories.create(otpData);
    if (!otpCreated) {
      console.error("ERROR====> OTP CREATION FAILED:", otpCreated);
      throw errorUtilities.createError(
        OtpResponses.OTP_CREATION_FAILED,
        StatusCodes.InternalServerError,
      );
    }
    const emailData = {
      email: user.email,
      otp: otp,
      firstName: user.firstName,
    };
    try {
      await axios.post(
        `${config.NOTIFICATION_SERVICE_ROUTE}/auth-notification/resend-verification-otp`,
        emailData,
      );
    } catch (error: any) {
      console.error(`Error Resending Verification Mail: ${error.message}`);
      throw errorUtilities.createError(
        OtpResponses.OTP_RESEND_FAILED,
        StatusCodes.InternalServerError,
      );
    }

    return responseUtilities.handleServicesResponse(
      StatusCodes.Created,
      GeneralResponses.USER_REGSTRATION_SUCCESSFUL,
      user.email,
    );
  },
);

const loginUserService = errorUtilities.withServiceErrorHandling(
  async (loginPayload: {
    email: string;
    password: string;
    stayLoggedIn: boolean;
    timeZone: string;
  }) => {
    const { email, password, stayLoggedIn, timeZone } = loginPayload;

    const user = await usersRepositories.getOne({ email });

    if (!user) {
      throw errorUtilities.createError(
        GeneralResponses.USER_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }

    if (!user.isActive) {
      throw errorUtilities.createError(
        GeneralResponses.INACTIVE_ACCOUNT,
        StatusCodes.Forbidden,
      );
    }

    if (user.isBlocked) {
      throw errorUtilities.createError(
        GeneralResponses.BLOCKED_ACCOUNT,
        StatusCodes.Forbidden,
      );
    }

    // Do not send verification emails to an unverified account until the
    // requester has demonstrated knowledge of that account's password.
    const isPasswordValid = typeof user.password === "string" &&
      await helperFunctions.comparePasswords(password, user.password);
    if (!isPasswordValid) {
      throw errorUtilities.createError(
        GeneralResponses.INVALID_CREDENTIALS,
        StatusCodes.Unauthorized,
      );
    }

    if (!user.isVerified) {
      const unverified_message = SpecialCodeMessage.UNVERIFIED_ACCOUNT;

      const codeDetails = [unverified_message, user?.email];

      const otp = helperFunctions.generateOtp(6);

      const hashedOtp = await helperFunctions.hashPassword(otp);

      const otpData = {
        id: v4(),
        userId: user.id,
        otp: hashedOtp,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        isUsed: false,
        notificationType: OtpNotificationType.EMAIL,
        attempts: 0,
        verifiedAt: null,
      };

      const otpCreated = await otpRepositories.create(otpData);

      if (!otpCreated) {
        console.error("ERROR====> OTP CREATION FAILED:", otpCreated);
        throw errorUtilities.createError(
          GeneralResponses.UNVERIFIED_ACCOUNT,
          StatusCodes.InternalServerError,
          codeDetails,
        );
      }
      const emailData = {
        email: user.email,
        otp: otp,
        firstName: user.firstName,
      };
      try {
        await axios.post(
          `${config.NOTIFICATION_SERVICE_ROUTE}/auth-notification/resend-verification-otp`,
          emailData,
        );
      } catch (error: any) {
        console.error(`Error Resending Verification Mail: ${error.message}`);
        throw errorUtilities.createError(
          GeneralResponses.UNVERIFIED_ACCOUNT,
          StatusCodes.InternalServerError,
          codeDetails,
        );
      }
      throw errorUtilities.createError(
        GeneralResponses.UNVERIFIED_ACCOUNT,
        StatusCodes.Forbidden,
        codeDetails,
      );
    }

    const accessTokenData = {
      data: {
        userId: user.id,
        email: user.email,
        role: user.role,
      },
      expires: "2h",
    };

    const refreshTokenData = {
      data: {
        userId: user.id,
        email: user.email,
        role: user.role,
        stayLoggedIn: Boolean(stayLoggedIn),
      },
      expires: "60d",
    };

    const accessToken = helperFunctions.generateToken(accessTokenData);
    const refreshToken = helperFunctions.generateToken(refreshTokenData);

    await userRepositories.updateOne(
      {
        id: user.id,
      },
      {
        refreshToken,
        timeZone,
      },
    );

    let userSub;
    try {
      userSub = await axios.get(
        `${config.PAYMENT_SERVICE_ROUTE}/subscription-plans/user-subscription`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );
    } catch (error: any) {
      console.error(`Error fetching user Sub: ${error.message}`);
    }

    const userDetails: Record<string, any> =
      await usersRepositories.extractUserDetails(user);

    userDetails.languageId = config.YORUBA_LANGUAGE_ID!;

    userDetails.userSubscription = userSub?.data?.data;

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      GeneralResponses.SUCCESSFUL_LOGIN,
      { token: accessToken, refreshToken, user: userDetails },
    );
  },
);

const passwordResetRequestService = errorUtilities.withServiceErrorHandling(
  async (email: string) => {
    const user = await usersRepositories.getOne({ email: email }, [
      "id",
      "email",
      "role",
      "isVerified",
      "firstName",
      "isActive",
      "isBlocked",
    ]);
    if (!user) {
      throw errorUtilities.createError(
        GeneralResponses.USER_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }
    if (!user.isVerified) {
      throw errorUtilities.createError(
        GeneralResponses.UNVERIFIED_ACCOUNT,
        StatusCodes.Forbidden,
      );
    }
    if (!user.isActive) {
      throw errorUtilities.createError(
        GeneralResponses.INACTIVE_ACCOUNT,
        StatusCodes.Forbidden,
      );
    }

    if (user.isBlocked) {
      throw errorUtilities.createError(
        GeneralResponses.BLOCKED_ACCOUNT,
        StatusCodes.Forbidden,
      );
    }
    const tokenData = {
      data: {
        userId: user.id,
        email: user.email,
        role: user.role,
        purpose: "password-reset",
        jti: randomUUID(),
      },
      expires: "10min",
    };
    const token = helperFunctions.generateToken(tokenData);

    // Retain only a digest, not the emailed bearer token. The existing
    // accessToken column also stores short-lived Google exchange codes; each
    // flow uses its own prefix/format and issuance replaces prior pending codes.
    const resetDigest = createHash("sha256").update(token).digest("hex");
    const [stored] = await Users.update(
      { accessToken: `reset:${resetDigest}` },
      { where: { id: user.id } },
    );
    if (stored !== 1) {
      throw errorUtilities.createError(
        GeneralResponses.FAILED_PASSWORD_RESET,
        StatusCodes.InternalServerError,
      );
    }

    const emailData = {
      email: user.email,
      resetUrl: `${config.PASSWORD_RESET_URL!}?token=${token}`,
      firstName: user.firstName,
    };
    try {
      await axios.post(
        `${config.NOTIFICATION_SERVICE_ROUTE}/auth-notification/reset-password-link`,
        emailData,
        {
          timeout: 100000,
          headers: {
            "Content-Type": "application/json",
          },
        },
      );

      // if (sendLink.status !== 200) {
      //     // const errorMessage = sendLink.status === 403
      //     //     ? "User is not authorized for beta testing"
      //     //     : sendLink.data.message || "Beta tester check failed";
      //     throw errorUtilities.createError(errorMessage, sendLink.status);
      // }
    } catch (error: any) {
      console.log("📊 Error details:", {
        status: error.response?.status,
        statusText: error.response?.statusText,
        data: error.response?.data,
        code: error.code,
        message: error.message,
      });
      // if (error.response?.status === 404) {
      //         throw errorUtilities.createError("User not found in founders circle, please join the founders circle", 404);
      //     } else if (error.response?.status === 403) {
      //             throw errorUtilities.createError("User is not authorized for beta testing", 403);
      //         } else {
      throw errorUtilities.createError(
        error?.response?.data?.message,
        error?.response?.status,
      );
      // }
    }
    return responseUtilities.handleServicesResponse(
      StatusCodes.Created,
      GeneralResponses.SUCCESSFUL_PASSWORD_RESET_LINK_SENT,
      user.email,
    );
  },
);

const resetPasswordService = errorUtilities.withServiceErrorHandling(
  async (resetPayload: {
    token: string;
    newPassword: string;
    confirmNewPassword: string;
  }) => {
    const { token, newPassword, confirmNewPassword } = resetPayload;
    if (newPassword !== confirmNewPassword) {
      throw errorUtilities.createError(
        GeneralResponses.MISMATCHED_PASSWORD,
        StatusCodes.BadRequest,
      );
    }
    const tokenValidation = helperFunctions.validateToken(token);
    const { userId, purpose } = tokenValidation as { userId: string; purpose?: string };
    if (!userId || purpose !== "password-reset") {
      console.error(
        "ERROR====> PASSWORD RESET ERROR: Invalid token: Missing user ID",
      );
      throw errorUtilities.createError(
        GeneralResponses.INVALID_TOKEN,
        StatusCodes.BadRequest,
      );
    }
    const user = await usersRepositories.getOne({ id: userId }, [
      "id",
      "email",
      "password",
      "role",
      "isVerified",
      "isActive",
      "isBlocked",
      "firstName",
      "accessToken",
    ]);
    if (!user) {
      throw errorUtilities.createError(
        GeneralResponses.USER_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }
    if (!user.isVerified) {
      throw errorUtilities.createError(
        GeneralResponses.UNVERIFIED_ACCOUNT,
        StatusCodes.Forbidden,
      );
    }
    if (!user.isActive) {
      throw errorUtilities.createError(
        GeneralResponses.INACTIVE_ACCOUNT,
        StatusCodes.Forbidden,
      );
    }

    if (user.isBlocked) {
      throw errorUtilities.createError(
        GeneralResponses.BLOCKED_ACCOUNT,
        StatusCodes.Forbidden,
      );
    }
    const resetDigest = createHash("sha256").update(token).digest("hex");
    const expectedResetToken = `reset:${resetDigest}`;
    if (user.accessToken !== expectedResetToken) {
      throw errorUtilities.createError(
        "This password reset link has already been used or is no longer valid. Please request a new link.",
        StatusCodes.BadRequest,
      );
    }

    const hashedPassword = await helperFunctions.hashPassword(newPassword);
    // Conditional update makes the reset single-use, even under concurrent
    // requests. Also revoke the server-side session after a password change.
    const [updated] = await Users.update(
      {
        password: hashedPassword,
        accessToken: "",
        refreshToken: "",
        lastPasswordChangeAt: new Date(),
      },
      { where: { id: userId, accessToken: expectedResetToken } },
    );
    if (updated !== 1) {
      throw errorUtilities.createError(
        "This password reset link has already been used or is no longer valid. Please request a new link.",
        StatusCodes.BadRequest,
      );
    }
    const emailData = {
      email: user.email,
      firstName: user.firstName,
    };
    const emailPayload = {
      url: `${config.NOTIFICATION_SERVICE_ROUTE}/auth-notification/password-reset-success`,
      emailData,
    };
    endpointCallsUtilities
      .processEmailsInBackground(emailPayload)
      .catch((error) => {
        console.error(
          `Background email processing failed for ${user.email}:`,
          error.message,
        );
      });
    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      GeneralResponses.SUCCESSFUL_PASSWORD_RESET,
      { email: user.email },
    );
  },
);

const changePasswordService = errorUtilities.withServiceErrorHandling(
  async (userId, currentPassword, newPassword, confirmNewPassword) => {
    if (newPassword !== confirmNewPassword) {
      throw errorUtilities.createError(
        GeneralResponses.MISMATCHED_PASSWORD,
        StatusCodes.BadRequest,
      );
    }

    const user = await usersRepositories.getOne({ id: userId }, [
      "id",
      "email",
      "password",
      "firstName",
    ]);

    if (!user) {
      throw errorUtilities.createError(
        GeneralResponses.USER_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }

    const isCurrentPasswordValid = await helperFunctions.comparePasswords(
      currentPassword,
      user.password,
    );

    if (!isCurrentPasswordValid) {
      throw errorUtilities.createError(
        "The current password you entered is incorrect",
        StatusCodes.Unauthorized,
      );
    }

    const hashedNewPassword = await helperFunctions.hashPassword(newPassword);

    const updatedUser = await usersRepositories.updateOne(
      { id: userId },
      { password: hashedNewPassword },
    );

    if (!updatedUser) {
      throw errorUtilities.createError(
        GeneralResponses.FAILED_PASSWORD_CHANGE,
        StatusCodes.InternalServerError,
      );
    }

    const emailData = {
      email: user.email,
      firstName: user.firstName,
    };

    const emailPayload = {
      url: `${config.NOTIFICATION_SERVICE_ROUTE}/auth-notification/password-change-success`,
      emailData,
    };

    endpointCallsUtilities
      .processEmailsInBackground(emailPayload)
      .catch((error) => {
        console.error(
          `Background email processing failed for ${user.email}:`,
          error.message,
        );
      });

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      GeneralResponses.SUCCESSFUL_PASSWORD_CHANGE,
      { email: user.email },
    );
  },
);

const editUserNamesService = errorUtilities.withServiceErrorHandling(
  async (
    updateData: { firstName?: string; lastName?: string },
    userId: string,
  ) => {
    const previousUser = await Users.findByPk(userId);
    if (!previousUser) {
      throw errorUtilities.createError("User not found", StatusCodes.NotFound);
    }
    const previousName = publicLeaderboardName(previousUser.firstName, previousUser.lastName);
    const updatedUser = await usersRepositories.updateOne(
      { id: userId },
      updateData,
    );
    if (updatedUser) {
      await syncLeaderboardNameAfterProfileEdit(userId, previousName);
    }

    if (!updatedUser) {
      throw errorUtilities.createError(
        GeneralResponses.PROCESS_UNSSUCCESSFUL,
        StatusCodes.InternalServerError,
      );
    }

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      GeneralResponses.PROCESS_SUCCESSFUL,
    );
  },
);

const getSingleUserDetailsService = errorUtilities.withServiceErrorHandling(
  async (userId: string) => {
    const [getUser, completedLessonsCount, totalLessonsCount] =
      await Promise.all([
        userRepositories.getOne({ id: userId }),
        UserLessons.count({ where: { userId, isCompleted: true } }),
        Lessons.count(),
      ]);

    if (!getUser) {
      throw errorUtilities.createError(
        GeneralResponses.USER_NOT_FOUND,
        StatusCodes.NotFound,
      );
    }
    const newUser = await userRepositories.extractUserDetails(getUser);

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      GeneralResponses.PROCESS_SUCCESSFUL,
      { ...newUser, timeZone: getUser.timeZone ?? null, completedLessonsCount, totalLessonsCount },
    );
  },
);

export default {
  registerUserService,
  verifyUserAccountService,
  resendVerificationOtpService,
  loginUserService,
  passwordResetRequestService,
  resetPasswordService,
  changePasswordService,
  editUserNamesService,
  getSingleUserDetailsService,
};
