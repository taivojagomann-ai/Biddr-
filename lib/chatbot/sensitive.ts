// Sensitive data in support chat messages (DECISIONS.md point 19): card numbers, card
// security codes, passwords and ID document or personal ID numbers are removed before a
// message is stored or sent to the model. The assistant is then told to warn the user.

export type SensitiveKind = "card number" | "card security code" | "password" | "ID number";

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const removed = (kind: SensitiveKind) => `[${kind} removed]`;

/** The message with sensitive data replaced, and what was found. */
export function maskSensitive(text: string): { text: string; found: SensitiveKind[] } {
  const found = new Set<SensitiveKind>();
  let s = text;

  // Card numbers: 13-19 digits, optionally grouped with spaces or dashes, passing the Luhn check.
  s = s.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (m) => {
    const digits = m.replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19 || !luhn(digits)) return m;
    found.add("card number");
    return removed("card number");
  });

  // Card security codes: "CVV 123", "CVC: 1234", "security code 123".
  s = s.replace(/\b(cvv2?|cvc2?|cid|security code|turvakood)\s*(?:is|on|:|=|-)?\s*\d{3,4}\b/gi, (_m, label: string) => {
    found.add("card security code");
    return `${label} ${removed("card security code")}`;
  });

  // Passwords and PINs: "password: hunter2", "my parool on xyz", "PIN 1234".
  s = s.replace(
    /\b(password|passcode|passphrase|parool|salasõna|passwort|mot de passe|contraseña|hasło|pin(?: code)?)\s*(?:is|on|ist|est|es|jest|:|=|-)?\s*\S+/gi,
    (_m, label: string) => {
      found.add("password");
      return `${label} ${removed("password")}`;
    },
  );

  // ID documents: "passport number AB1234567", "ID card no. 123456789", "isikukood 38001010000".
  s = s.replace(
    /\b(passport|id card|identity card|id document|document number|personal code|personal id|isikukood|ID[- ]?(?:number|no\.?|nr\.?))\s*(?:number|no\.?|nr\.?)?\s*(?:is|on|:|#|=|-)?\s*[A-Z0-9]{6,14}\b/gi,
    (_m, label: string) => {
      found.add("ID number");
      return `${label} ${removed("ID number")}`;
    },
  );

  // Estonian-style personal ID codes on their own (11 digits with a valid date).
  s = s.replace(/\b[1-6]\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{4}\b/g, () => {
    found.add("ID number");
    return removed("ID number");
  });

  return { text: s, found: [...found] };
}
