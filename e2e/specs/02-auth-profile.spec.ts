// Area 2: sign-in (a 6-digit email code, no link, read from the local mail catcher),
// first-time profile setup, redirects, validation and signing out.
import { test, expect, signIn, expectAccessible } from "../support/fixtures";
import { codeFrom, latestEmail } from "../support/mail";
import { createUser } from "../support/factory";

const freshEmail = () => `e2e-login-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`;

async function requestEmail(page: import("@playwright/test").Page, email: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  const sentAt = new Date(Date.now() - 2000);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  return latestEmail(email, sentAt);
}

test.describe("sign in and profile", () => {
  test("a new user signs in with the email code, sets up a profile and returns to the page they wanted", async ({ page }) => {
    const email = freshEmail();
    await page.goto("/sell");
    await expect(page).toHaveURL(/\/login\?next=%2Fsell/);
    const mail = await requestEmail(page, email);
    await page.getByLabel("6-digit code").fill(codeFrom(mail.text));
    await page.getByRole("button", { name: "Sign in with code" }).click();

    // First sign-in: profile setup, with the original page kept.
    await expect(page).toHaveURL(/\/account\/setup\?next=%2Fsell/);
    await expectAccessible(page, "Profile setup");
    const username = `new_${Date.now().toString(36)}`.slice(0, 24);
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Full name").fill("Test Person");
    await page.getByLabel("Country", { exact: true }).selectOption("DE");
    await page.getByLabel("Phone", { exact: true }).fill("+49 151 2345 6789");
    await page.getByRole("button", { name: "Save and continue" }).click();
    await expect(page.getByText("Accept the Terms and Conditions and the Privacy Policy to continue.")).toBeVisible();
    await page.getByLabel(/I am 18 or older and I accept the Terms and Conditions/).check();
    await page.getByRole("button", { name: "Save and continue" }).click();
    await expect(page).toHaveURL(/\/sell$/);

    // Saved values reload.
    await page.goto("/account/setup");
    await expect(page.getByLabel("Username")).toHaveValue(username);
    await expect(page.getByLabel("Country", { exact: true })).toHaveValue("DE");
    await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(/\+49/);
  });

  test("the email has a code and no link, and the page says the code lasts 10 minutes", async ({ page }) => {
    const user = await createUser();
    await page.goto("/login?next=%2Fhow-it-works");
    const mail = await requestEmail(page, user.email);
    expect(mail.html).not.toMatch(/\/auth\/v1\/verify/);
    expect(mail.html).not.toMatch(/href=/);
    expect(mail.html).toContain("This code expires in 10 minutes.");
    await expect(page.getByText("The code expires in 10 minutes.")).toBeVisible();
    await page.getByLabel("6-digit code").fill(codeFrom(mail.text));
    await page.getByRole("button", { name: "Sign in with code" }).click();
    await expect(page).toHaveURL(/\/how-it-works$/);
    // Signed in: the notification bell shows in the header (desktop and phone).
    await expect(page.getByRole("button", { name: /^Notifications, / })).toBeVisible();
  });

  test("the right code still works after a wrong try", async ({ page }) => {
    const user = await createUser();
    await page.goto("/login");
    const first = await requestEmail(page, user.email);
    await page.getByLabel("6-digit code").fill("000000");
    await page.getByRole("button", { name: "Sign in with code" }).click();
    await expect(page.getByText("That code is wrong. Check the latest email")).toBeVisible();
    // A valid code still works after a wrong try.
    await page.getByLabel("6-digit code").fill(codeFrom(first.text));
    await page.getByRole("button", { name: "Sign in with code" }).click();
    await expect(page).toHaveURL("http://localhost:3100/");
  });

  test("a code older than 10 minutes is reported as expired", async ({ page }) => {
    const user = await createUser();
    // The page's clock runs 11 minutes ahead after the code was requested.
    await page.goto("/login");
    await requestEmail(page, user.email);
    await page.evaluate(() => {
      const real = Date.now.bind(Date);
      Date.now = () => real() + 11 * 60 * 1000;
    });
    await page.getByLabel("6-digit code").fill("000000");
    await page.getByRole("button", { name: "Sign in with code" }).click();
    await expect(page.getByText("That code has expired, request a new one.")).toBeVisible();
  });

  test("a wrong code is refused with a clear message", async ({ page }) => {
    const user = await createUser();
    await page.goto("/login");
    await requestEmail(page, user.email);
    await page.getByLabel("6-digit code").fill("000000");
    await page.getByRole("button", { name: "Sign in with code" }).click();
    await expect(page.getByText("That code is wrong. Check the latest email")).toBeVisible();
  });

  for (const evil of ["https://evil.example", "//evil.example", "/\\evil.example", "/login"]) {
    test(`ignores an unsafe next address (${evil}) after sign-in`, async ({ page }) => {
      const user = await createUser();
      await page.goto(`/login?next=${encodeURIComponent(evil)}`);
      const mail = await requestEmail(page, user.email);
      await page.getByLabel("6-digit code").fill(codeFrom(mail.text));
      await page.getByRole("button", { name: "Sign in with code" }).click();
      await expect(page).toHaveURL("http://localhost:3100/");
    });
  }

  test("the profile and the account menu show the account's email", async ({ page, context, isMobile }) => {
    const user = await createUser();
    await signIn(context, user);
    await page.goto("/account/setup");
    const section = page.getByRole("region", { name: "Email" });
    await expect(section).toContainText(user.email);
    await expect(section).toContainText("You sign in with this address");
    // It isn't an editable field.
    await expect(section.getByRole("textbox")).toHaveCount(0);
    // "Signed in as" in the menu.
    await page.getByRole("button", { name: isMobile ? /^Menu/ : /account menu/ }).click();
    await expect(page.getByText(`Signed in as ${user.email}`).locator("visible=true")).toBeVisible();
  });

  test("profile validation: username rules, taken username, EU country and phone format", async ({ page, context }) => {
    const taken = await createUser();
    const user = await createUser({ complete: false });
    await signIn(context, user);
    await page.goto("/account/setup");
    const save = page.getByRole("button", { name: /Save and continue|Save changes/ });

    await page.getByLabel("Username").fill("No Spaces!");
    await page.getByLabel("Full name").fill("Test Person");
    await page.getByLabel("Phone", { exact: true }).fill("12345");
    await page.getByLabel(/I am 18 or older and I accept the Terms and Conditions/).check();
    await save.click();
    await expect(page.getByText("Use 3–24 lowercase letters, numbers or _.")).toBeVisible();
    await expect(page.getByText("Choose your country.")).toBeVisible();
    await expect(page.getByText(/Enter the number with its country code/)).toBeVisible();
    await expect(page.getByLabel("Username")).toHaveAttribute("aria-invalid", "true");

    await page.getByLabel("Username").fill(taken.username!);
    await page.getByLabel("Country", { exact: true }).selectOption("FI");
    await page.getByLabel("Phone", { exact: true }).fill("+358 40 1234567");
    await save.click();
    await expect(page.getByText("That username is taken. Try another.")).toBeVisible();

    const options = await page.getByLabel("Country", { exact: true }).locator("option:not([disabled])").count();
    expect(options).toBe(27);
  });

  test("signing out ends the session, and protected pages send you to sign in", async ({ page, context, isMobile }) => {
    const user = await createUser();
    await signIn(context, user);
    await page.goto("/account/listings");
    await expect(page.getByRole("heading", { name: "My listings" })).toBeVisible();
    // Desktop: the account menu under the username. Phones: the Menu button.
    await page.getByRole("button", { name: isMobile ? "Menu" : new RegExp(`${user.username}`) }).first().click();
    await page.getByRole("button", { name: "Sign out" }).locator("visible=true").click();
    await expect(page).toHaveURL("http://localhost:3100/");
    for (const path of ["/account/listings", "/account/watchlist", "/account/notifications", "/sell", "/admin"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/login\?next=/);
    }
  });
});
