// Who uses the feedback panel, and what they do with it. The package has no
// pages of its own, so Airlock plays this on a small made-up site that mounts
// it: `site.tsx` is the site, `world.ts` its feedback. Data only: Airlock reads
// this file without any settings.
export default {
  name: "Billet Feedback",
  build: ["bun", "run", "airlock/build.ts"],
  start: ["bun", "run", "airlock/serve.ts"],
  world: "airlock/world.ts",
  assets: "dist/airlock",
  connections: 3,
  env: { FEEDBACK_ENABLED: "true" },
  users: {
    guest: "Signed out",
    reviewer: "Client with an account (Sam)",
    team: "Team member (Rae)",
  },
  walk: {
    from: ["/", "/admin/feedback"],
    // This one makes a day go by: it answers what's open and sends the emails.
    skip: ["^/later"],
  },
  roles: [
    {
      user: "guest",
      name: "Visitor",
      about: "Looking at the new site on staging, with no account",
      steps: [
        { name: "Opens the site", open: "/" },
        { name: "Opens the feedback panel", press: ".bf-toggle" },
        {
          name: "Sends a comment",
          press: ".bf-send-row .bf-primary",
          fill: {
            "bf-comment": "Can the opening hours go on the home page?",
            "bf-name": "Priya",
          },
        },
        {
          name: "Asks to be emailed",
          press: ".bf-updates button[type=submit]",
          fill: { "bf-updates-email": "priya@client.invalid" },
        },
        { name: "Follows the link", emailTo: "priya@client.invalid" },
        { name: "Confirms the address", press: "button[value=confirm]" },
      ],
    },
    {
      user: "reviewer",
      name: "Client",
      about: "Left comments on the new site, and wants to know what's done",
      steps: [
        { name: "Opens the site", open: "/" },
        { name: "Opens the feedback panel", press: ".bf-toggle" },
        { name: "Looks at what's done", press: "#bf-tab-done" },
        {
          name: "Opens the conversation",
          press: ".bf-tabpanel .bf-entry",
        },
      ],
    },
    {
      user: "team",
      name: "Team member",
      about: "Works through what the client has said",
      steps: [
        { name: "Opens the inbox", open: "/admin/feedback" },
        {
          name: "Opens a comment",
          press: ".bf-inbox-rows a[href*='id=2']",
        },
        {
          name: "Replies and resolves it",
          press: "button[value=reply_resolve]",
          fill: { body: "Done. It says “Book a table” now." },
        },
      ],
    },
  ],
};
