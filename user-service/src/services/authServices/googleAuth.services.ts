import { googleRegistrationProtectionEnabled } from "../../middleware/googleRegistrationProof.middleware";
import { Profile, VerifyCallback } from "passport-google-oauth20";
import usersRepositories from "../../repositories/userRepositories/users.repositories";
import { v4 } from "uuid";
import { queueAdminAlert } from "../../../../shared/admin-alerts/outbox";
import axios from "axios";
import { Request, Response } from "express";
import { GeneralResponses } from "../../responses/generalResponses/general.responses";
import { StatusCodes } from "../../../../shared/statusCodes/statusCodes.responses";
import {
  responseUtilities,
  errorUtilities,
} from "../../../../shared/utilities";
import { helperFunctions, endpointCallsUtilities } from "../../utilities/index";
import config from "../../../../config/config";
import Users from "../../../../shared/entities/user-service-entities/users/users.entities";
import { Op } from "sequelize";
import { passwordSessionVersion } from "../../../../shared/middleware/passwordSessionVersion";
import userRepositories from "../../repositories/userRepositories/users.repositories";
import {
  UserRoles,
  RegisterMethods,
} from "../../../../shared/databaseTypes/user-service-types";

const googleOAuthRegister = async (
  request: Request,
  accessToken: string,
  refreshToken: string,
  profile: Profile,
  done: VerifyCallback,
) => {
  try {
    const verifiedTimezone = request.res?.locals.googleRegistrationTimezone;
    if (googleRegistrationProtectionEnabled() && typeof verifiedTimezone !== "string") {
      return done(new Error("google_security_verification_failed"));
    }
    let user = await usersRepositories.getOne(
      { email: profile.emails?.[0].value },
      ["id", "email"],
    );

    if (user) {
      return done(new Error("user_already_exists"));
    }

    // Create new user
    const createUserPayload = {
      id: v4(),
      firstName: profile?.name?.givenName || "",
      lastName: profile?.name?.familyName || "",
      email: profile?.emails?.[0].value || "",
      isVerified: true,
      isActive: true,
      isBlocked: false,
      isFirstTimeLogin: true,
      role: UserRoles.USER,
      noOfSubscriptions: 0,
      profilePicture: profile?.photos?.[0].value,
      googleAccessToken: accessToken,
      googleRefreshToken: refreshToken,
      registerMethod: RegisterMethods.GOOGLE,
      timeZone:
        verifiedTimezone || request?.query?.state ||
        Intl.DateTimeFormat().resolvedOptions().timeZone,
    };

    await usersRepositories.create(createUserPayload);

    const newUser: any = await userRepositories.getByPK(createUserPayload.id);

    const accessTokenData = {
      data: {
        userId: newUser.id,
        email: newUser.email,
        role: newUser.role,
        passwordVersion: passwordSessionVersion(newUser.lastPasswordChangeAt),
      },
      expires: "2h",
    };

    const refreshTokenData = {
      data: {
        userId: newUser.id,
        email: newUser.email,
        role: newUser.role,
        passwordVersion: passwordSessionVersion(newUser.lastPasswordChangeAt),
      },
      expires: "30d",
    };

    const appAccessToken = helperFunctions.generateToken(accessTokenData);
    const appRefreshToken = helperFunctions.generateToken(refreshTokenData);

    const [stored] = await Users.update(
      { refreshToken: appRefreshToken },
      { where: { id: newUser.id, lastPasswordChangeAt: newUser.lastPasswordChangeAt ?? { [Op.is]: null } }, logging: false },
    );
    if (stored !== 1) return done(new Error("registration_failed"));

    const userDetails: any =
      await usersRepositories.extractUserDetails(newUser);

    userDetails.languageId = config.YORUBA_LANGUAGE_ID!;

    const emailData = {
      email: createUserPayload.email,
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

    await queueAdminAlert("registration", newUser.id);

    done(null, {
      token: appAccessToken,
      refreshToken: appRefreshToken,
      user: userDetails,
      authType: "registration",
    });
  } catch (err) {
    return done(new Error("registration_failed"));
  }
};

const googleOAuthLogin = async (
  request: Request,
  accessToken: string,
  refreshToken: string,
  profile: Profile,
  done: VerifyCallback,
) => {
  try {
    let user = await usersRepositories.getOne(
      { email: profile.emails?.[0].value },
      [
        "id",
        "email",
        "firstName",
        "lastName",
        "isActive",
        "isBlocked",
        "registerMethod",
      ],
    );

    if (!user) {
      return done(new Error("user_not_found_please_register"));
    }

    if (user.registerMethod !== "google") {
      return done(new Error("user_used_another_login_method"));
    }

    if (!user.isActive || user.isBlocked) {
      return done(new Error("account_inactive_or_blocked"));
    }

    const newUser: any = await userRepositories.getByPK(user.id);

    const accessTokenData = {
      data: {
        userId: newUser.id,
        email: newUser.email,
        role: newUser.role,
        passwordVersion: passwordSessionVersion(newUser.lastPasswordChangeAt),
      },
      expires: "2h",
    };

    const refreshTokenData = {
      data: {
        userId: newUser.id,
        email: newUser.email,
        role: newUser.role,
        passwordVersion: passwordSessionVersion(newUser.lastPasswordChangeAt),
      },
      expires: "30d",
    };

    const appAccessToken = helperFunctions.generateToken(accessTokenData);
    const appRefreshToken = helperFunctions.generateToken(refreshTokenData);

    const [stored] = await Users.update(
      {
        googleAccessToken: accessToken,
        googleRefreshToken: refreshToken,
        refreshToken: appRefreshToken,
        timeZone: String(request?.query?.state || Intl.DateTimeFormat().resolvedOptions().timeZone),
      },
      { where: { id: newUser.id, lastPasswordChangeAt: newUser.lastPasswordChangeAt ?? { [Op.is]: null } }, logging: false },
    );
    if (stored !== 1) return done(new Error("login_failed"));

    const userDetails: any =
      await usersRepositories.extractUserDetails(newUser);

    userDetails.languageId = config.YORUBA_LANGUAGE_ID!;

    done(null, { token: appAccessToken, refreshToken: appRefreshToken, user: userDetails, authType: "login" });
  } catch (err) {
    return done(new Error("login_failed"));
  }
};

export default {
  googleOAuthRegister,
  googleOAuthLogin,
};
