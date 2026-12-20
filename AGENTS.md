# Notes for agents

## Account export and deletion (GDPR)

The account app assembles the user's data download (`exportAccount` in `src/server/auth.ts`, `exportUser` in
`src/server/handles.ts`) and deletes accounts (`deleteAccount`, `forget`), calling every app in `GRANT_APPS` that has
`hooks` for its part. Any change that adds or changes stored user data (a table, a column, a SuperTokens metadata key,
a file) updates the export and the deletion in the same change:

- **Export keeps** what is about the user or what they provided: emails, sign-in providers, handle, sign-in times,
  accepted terms, their recovery requests, and the ids needed to link items.
- **Export drops** what we don't have to give: secrets and credentials (tokens, hashes, grant secrets, refresh tokens),
  other users' identities (ids, names, emails), and purely internal technical fields.
- **Deletion** removes everything the export would show.
- Adjust the tests alongside.

Apps follow the same rule for their own hooks (`@awdlab/account/server`, `handleAccountHook`); an app with `hooks` in
`GRANT_APPS` must answer both hooks, or account deletion stops with an error for that app.

## Never commit

`docs/legal-compliance.md` (excluded in `.git/info/exclude`).
