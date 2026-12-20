(() => {
function normalizeCheckinUsername(input) {
  const value = String(input ?? "").normalize("NFKC").trim().toLowerCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{1,31}$/u.test(value)) {
    throw new Error("用户名须为 2–32 个字符，可用中英文、数字、下划线和连字符");
  }
  return value;
}

async function checkinAlias(normalized) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized)));
  const slug = Array.from(bytes.slice(0, 28), x => x.toString(16).padStart(2, "0")).join("");
  // Inert internal identifier for managed Supabase Auth; no email is requested or sent.
  return "u-" + slug + "@checkin.example.com";
}

function randomHex(size = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(size)), x =>
    x.toString(16).padStart(2, "0")).join("");
}

window.CheckinIdentity = Object.freeze({normalizeCheckinUsername, checkinAlias, randomHex});
})();
