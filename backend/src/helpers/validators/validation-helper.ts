import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import countries from 'i18n-iso-countries';
import validator from 'validator';
import { Messages } from '../../exceptions/text/messages.js';
import { isTest } from '../app/is-test.js';
import { Constants } from '../constants/constants.js';

export class ValidationHelper {
	public static isValidUrl(url: string): boolean {
		return validator.isURL(url);
	}

	public static isValidEmail(email: string): boolean {
		return validator.isEmail(email);
	}

	public static isValidUUID(uuid: string): boolean {
		return validator.isUUID(uuid);
	}

	public static isValidVerificationString(verificationString: string): boolean {
		return validator.isWhitelisted(verificationString, Constants.VERIFICATION_STRING_WHITELIST());
	}

	public static isValidPhoneNumber(phoneNumber: string): boolean {
		return validator.isMobilePhone(phoneNumber, 'any', { strictMode: false });
	}

	public static isValidRgbColor(rgbColor: string): boolean {
		return validator.isRgbColor(rgbColor);
	}

	public static isValidHexColor(hexColor: string): boolean {
		return validator.isHexColor(hexColor);
	}

	public static isValidHslColor(hslColor: string): boolean {
		return validator.isHSL(hslColor);
	}

	public static isValidJSON(jsonString: string): boolean {
		if (typeof jsonString !== 'string') {
			return false;
		}
		return validator.isJSON(jsonString);
	}

	public static isValidJWT(token: string): boolean {
		return validator.isJWT(token);
	}

	public static isValidDomain(domain: string): boolean {
		return validator.isFQDN(domain, { require_tld: true });
	}

	public static isValidCountryCode(countryCode: string): boolean {
		return countries.isValid(countryCode);
	}

	// Checks a link base from the SaaS service before an email uses it. `expectedPath` is the only
	// path that the flow accepts. The result is a new URL from the parsed origin and `expectedPath`.
	// The input string never goes into an email: `new URL()` accepts spaces and line breaks in it.
	// A bad base gives null. The caller then uses the default link, and the operation does not fail.
	public static resolveEmailVerificationLinkBase(
		linkBase: string | null | undefined,
		expectedPath: string,
	): string | null {
		if (typeof linkBase !== 'string' || !URL.canParse(linkBase)) {
			return null;
		}
		const parsed = new URL(linkBase);
		if (!ValidationHelper.isAllowedEmailLinkOrigin(parsed)) {
			return null;
		}
		if (parsed.username || parsed.password || parsed.search || parsed.hash) {
			return null;
		}
		if (parsed.pathname.replace(/\/+$/, '') !== expectedPath) {
			return null;
		}
		return `${parsed.origin}${expectedPath}`;
	}

	public static validateOrThrowHttpExceptionEmail(email: string): boolean {
		const isEmailValid = ValidationHelper.isValidEmail(email);
		if (isEmailValid) {
			return true;
		}
		throw new BadRequestException(Messages.EMAIL_INVALID);
	}

	public static isValidNanoId(id: string): boolean {
		if (typeof id !== 'string') {
			return false;
		}
		const validChars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
		if (id.length !== 8) {
			return false;
		}
		for (let i = 0; i < id.length; i++) {
			if (!validChars.includes(id[i])) {
				return false;
			}
		}
		return true;
	}

	public static isPasswordStrongOrThrowError(password: string): boolean {
		if (isTest()) {
			return true;
		}
		const result = validator.isStrongPassword(password, {
			minLength: 8,
			minLowercase: 1,
			minUppercase: 1,
			minNumbers: 1,
			minSymbols: 0,
			returnScore: false,
			pointsPerUnique: undefined,
			pointsPerRepeat: undefined,
			pointsForContainingLower: undefined,
			pointsForContainingUpper: undefined,
			pointsForContainingNumber: undefined,
			pointsForContainingSymbol: undefined,
		});
		if (!result) {
			throw new HttpException(
				{
					message: Messages.PASSWORD_WEAK,
				},
				HttpStatus.BAD_REQUEST,
			);
		}
		return result;
	}

	// Production accepts only `https` on the default port of a known domain. Other environments also
	// accept `http`, a custom port and the loopback hosts.
	private static isAllowedEmailLinkOrigin(url: URL): boolean {
		const isProduction = process.env.NODE_ENV === 'production';
		if (url.protocol !== 'https:' && (isProduction || url.protocol !== 'http:')) {
			return false;
		}
		if (isProduction && url.port) {
			return false;
		}
		const allowedHostnames = new Set<string>(Constants.PRIMARY_SAAS_DOMAINS);
		// `APP_DOMAIN_ADDRESS` can be a bare hostname.
		allowedHostnames.add(
			URL.canParse(Constants.APP_DOMAIN_ADDRESS)
				? new URL(Constants.APP_DOMAIN_ADDRESS).hostname
				: Constants.APP_DOMAIN_ADDRESS,
		);
		if (!isProduction) {
			allowedHostnames.add('localhost');
			allowedHostnames.add('127.0.0.1');
		}
		return allowedHostnames.has(url.hostname);
	}
}
