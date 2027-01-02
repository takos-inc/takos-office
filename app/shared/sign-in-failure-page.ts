/** Why a sign-in that came back to the app did not finish. */
export type SignInFailure = "restart" | "unconfirmed";

const COPY = {
  en: {
    again: "Sign in again",
    restart: {
      title: "Sign-in didn't finish",
      body: "It was cancelled, took too long, or was started in another browser. Sign in again to continue.",
    },
    unconfirmed: {
      title: "Couldn't confirm your sign-in",
      body: "The sign-in service may be unavailable for a moment. Wait a little, then sign in again.",
    },
  },
  ja: {
    again: "もう一度サインイン",
    restart: {
      title: "サインインが完了しませんでした",
      body: "途中で取り消されたか、時間がかかりすぎたか、別のブラウザーで始められました。もう一度サインインしてください。",
    },
    unconfirmed: {
      title: "サインインを確認できませんでした",
      body: "サインインサービスが一時的に使えない可能性があります。少し待ってから、もう一度サインインしてください。",
    },
  },
} as const;

/**
 * The page a browser sees when its sign-in fails on the way back, styled like
 * the Office shell. Every word is fixed here; nothing from the request or from
 * the sign-in service is shown.
 */
export function renderSignInFailurePage(
  failure: SignInFailure,
  lang: "en" | "ja",
): string {
  const copy = COPY[lang];
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${copy[failure].title} - Takos Office</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; padding: 24px;
    display: flex; align-items: center; justify-content: center;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: #f7f8fa; color: #1f2937;
  }
  main { display: flex; flex-direction: column; align-items: center; gap: 10px; max-width: 360px; text-align: center; }
  .mark { width: 22px; height: 22px; border-radius: 6px; background: linear-gradient(135deg,#2563eb,#16a34a); }
  h1, p { margin: 0; }
  h1 { font-size: 17px; font-weight: 600; }
  p { font-size: 14px; line-height: 1.5; color: #4b5563; }
  a {
    display: inline-flex; align-items: center; min-height: 44px; margin-top: 6px;
    padding: 10px 16px; border-radius: 8px; font-size: 14px; font-weight: 600;
    background: #2563eb; color: #fff; text-decoration: none;
  }
  a:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f1115; color: #e5e7eb; }
    p { color: #a1a1aa; }
  }
</style>
</head>
<body>
  <main>
    <span class="mark" aria-hidden="true"></span>
    <h1>${copy[failure].title}</h1>
    <p>${copy[failure].body}</p>
    <a href="/api/auth/login">${copy.again}</a>
  </main>
</body>
</html>`;
}
