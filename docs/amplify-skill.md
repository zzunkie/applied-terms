# Building Applied Terms with the AWS Amplify skill

The app was built by a coding agent (Claude Code) with the AWS Amplify skill from the Agent
Toolkit for AWS installed. This page records the installation and the places where the
skill's rules decided how the code is written.

## Installation

```sh
$ aws agent-toolkit add-skill --skill-name aws-amplify --agent claude-code
  Installed aws-amplify (v3) to Claude Code — <claude-code config>/skills.

$ aws agent-toolkit list-installed-skills
{
    "skills": [
        {
            "agent": "Claude Code",
            "name": "aws-amplify",
            "path": "<claude-code config>/skills/aws-amplify/SKILL.md"
        }
    ]
}
```

For each Amplify step the agent opened the reference file the skill points to; 26 of them
over the project, among them getting started, migrations, row level security, policies, the
Data API, integrations and deployed-backend troubleshooting.

## Where the skill shaped the code

### Project and hosting

- The skill picks Gen 3 for a new project with a database and sign-in. The app was created
  with `npm create vite@latest -- --template react-ts` and `aws amplifygen3 local init --type
  fullstack`, and `amplify.jsonc` keeps the backend
  (email and password auth) next to the deploy settings.
- A Vite site plus one server route needed the Node.js adapter, which the skill's adapter
  table names: `npx @aws-amplifygen3/adapter-nodejs build --entrypoint server/index.mjs --route
  /api --static-dir dist`.
- Every deploy went to `preview` (`aws amplifygen3 deploy -e preview`), after a local
  `npm run build`. The skill makes a production deploy wait for an explicit yes from the
  owner.

### Database and access

- Schema changes are new files in `migrations/`, made with `aws amplifygen3 local migration
  create --description` and applied with `local migration apply`. An applied migration is
  never edited. When the third migration's per-day cap, written as a policy that counted rows
  of its own table, failed with `infinite recursion detected in policy`, the fix came as a
  fourth migration that drops the policy and adds a trigger.
- Each table's migration grants it, enables row level security and adds its policies with
  `(select auth.uid())`, as the skill's Backend Rule 4 requires
  (`migrations/20261210143819_create_terms_tables.sql`).
- The vendor's read-only link needs a signed-out visitor to read one row of a private
  table. The skill allows a definer function for this only when it returns just what that
  caller may see, sets `search_path = ''` and is granted only to the roles that need it.
  `shared_request(token)` follows that pattern and returns only the frozen snapshot of the
  request whose 64-character token matches.
- `aws amplifygen3 local db lint` reports no findings. Access was tested through the Data
  API as the owner, as a second user (0 rows of the first user's contracts, invoices and
  requests) and signed out, which is how the skill says to test policies.

### Bedrock

- The skill keeps integrations server-side. The browser never holds AWS credentials: it
  sends the PDF to `/api/extract-terms`, and the server calls Bedrock through an Amplify
  integration (`aws amplifygen3 integration connect`) pinned to one inference profile, Amazon
  Nova 2 Lite. Changing the model meant a new integration, since an integration's ARN
  cannot change.
- The server logs each call as the signed-in user, so row level security and a trigger
  enforce the 10-a-day cap; a signed-out request gets 401 and the 11th gets 429.

### Client

- Only the publishable key reaches the browser. It is inlined at build time from
  `AMPLIFY_BACKEND_URL` and `AMPLIFY_BACKEND_PUBLISHABLE_KEY` for the Data API client.
