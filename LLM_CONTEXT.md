# Koekalenteri LLM Context (Condensed)

## Project Overview
- Open-source system for retriever hunt test calendars and registrations in Finland
- **Backend**: AWS SAM, TypeScript Lambda, DynamoDB, API Gateway
- **Frontend**: React, TypeScript, Jotai, React Router
- **Tools**: i18next (localization), Vitest (testing)

## Key Folders
- `src/lambda/`: AWS Lambda handlers
- `src/pages/`: React components
- `src/lib/`: Utilities
- `src/types/`: TypeScript definitions
- `src/i18n/`: Localization files

## Core Patterns
- Serverless microservices with granular Lambdas
- Jotai atoms and derived atoms for frontend state
- Lambda handlers wrapped with shared `lambda` utility for error handling
- Use `response` utility for all API responses
- A request that turns out to be bad is thrown, never returned: `throw httpError(status, body)`
  answers with `body` as written (a string or an object); `throw new LambdaError(status, text)`
  answers `{ error: text }`. The `lambda` wrapper turns either into the response and logs a 4xx
  at info, a 5xx as an error. Anything else thrown is logged as an error and answered 500
  `{ error: 'Internal server error', requestId }`, whatever it was, so what failed stays in the log
  (KOE-1622). `authorizeAdmin`, `authorizeWithMemberOf` and `authorizeEvent` throw the same way and return the caller, so no handler checks a result;
  `authorizeOrganizer` does too, for a request that names a club, and returns the club's id.
  WebSocket route handlers use `wsLambda`, which answers a plain body (KOE-1342).

## DynamoDB Guidelines
- Access environment variables via `src/lambda/config.ts` (`CONFIG`)
- A table is read and written through its repository in `src/lambda/lib/repositories/`
  (`src/lambda/lib/repositories/README.md`); new table access goes there, not into a handler.
  A `CustomDynamoClient` reaches only the table it was built on; a write across tables is
  `documentTransaction`, whose items name their tables.

## Development Guidelines
- Follow existing patterns for consistency
- Validate types and run tests after changes
- Backend tests: `npm run test-backend`
- Database layer against DynamoDB-local: `npm run test-integration` (needs `npm run init-dynamodb`;
  see "Test Gotchas" in `AGENTS.md`)
- Fully test every new or changed function in `src/lambda/lib/`, including its
  normal path, edge cases, and error or invalid-input behavior where applicable.
- UI changes should follow existing styling conventions
- In Vitest mock assertions, prefer call matchers such as `toHaveBeenCalledWith`,
  `toHaveBeenNthCalledWith`, and `toHaveBeenCalledTimes` over reading
  `mock.calls` directly.
- Do not use type assertions (especially `as any` or `as unknown as`) to silence
  errors in production or test code. Model values and mocks with their real
  signatures, narrow unknown values safely, or express behavior directly with
  Vitest matchers. Any unavoidable boundary conversion needs a specific comment
  explaining why it is safe.
  The count of assertions and `any`s is ratcheted: `npm run ratchet` fails a commit
  that adds one. See "Lint Gates" in `AGENTS.md`.
