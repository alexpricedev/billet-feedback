// The made-up people on the sample site. Both are signed in by cookie alone:
// there's nothing real behind it.
export const COOKIE = "sample_session";
export const APP_NAME = "Fern & Fold";

export const SAM = {
  id: "u-sam",
  label: "Sam Carter",
  email: "sam@client.invalid",
  isAdmin: false,
};
export const RAE = {
  id: "u-rae",
  label: "Rae Okafor",
  email: "rae@studio.invalid",
  isAdmin: true,
};

/** Who each session belongs to. Any other is a guest's. */
export const SESSIONS: Record<string, typeof SAM> = {
  "sample-sam": SAM,
  "sample-rae": RAE,
};

/** Sam's stop link, so a walkthrough can open it from the foot of the email. */
export const SAM_STOP = "5a".repeat(32);
