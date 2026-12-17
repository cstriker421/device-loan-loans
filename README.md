# Device Loan: Loan Service

The **Loan Service** of the Campus Device Loan Program (Cloud Native DevOps assignment).
It owns device stock and loans: a student reserves a device of a given model, and the service
makes sure two students can never get the same physical device. It is one container in the
C4 Container diagram, with its own database and its own Function App.

## At a Glance

| | |
|---|---|
| C4 container | Loan Service, with the Loans DB |
| Technology | Azure Functions v4, Node.js 22, TypeScript, Cosmos DB for NoSQL (serverless) |
| Endpoints | `POST /api/loans` (student), `POST /api/loans/{loanId}/collect` and `/return` (staff), `GET /api/loans`, `GET /api/availability`, `GET /api/health` |
| Tests | **79 automated tests**, run with `npm test` and in CI on every push, no Azure needed |
| Sibling repositories | [`device-loan-catalogue`](https://github.com/cstriker421/device-loan-catalogue) (Catalogue Service). Web app and notification repositories are planned |
| Status | Reserve, collect, return, loan lists and availability are built, with Auth0 sign-in and role checks, and deployed to Test by GitHub Actions (see Status) |

## Quick Start for a Review

```bash
npm ci
npm test            # builds, then runs 79 tests with Node's built-in runner
```

The tests use in-memory fakes, so no database or account is needed. They cover the domain rules,
the Cosmos adapters against a stand-in container, the use cases, the token checks (with test tokens signed
by a locally generated key), and every endpoint, including 401 and 403 responses.

## API

Every endpoint except `/api/health` needs `Authorization: Bearer <Auth0 access token>` for the API
`https://deviceloan.api`. The caller's id is the token's `sub`, and the roles come from the claim
`https://deviceloan.api/roles`. No token or an invalid one gives `401` with `WWW-Authenticate: Bearer`;
the wrong role gives `403` (`forbidden`).

| Endpoint | Role | Success | Other answers |
|---|---|---|---|
| `POST /api/loans` | student | `201` with `{ "loan": … }`, `dueAt` exactly 48 hours after `reservedAt`. `200` with the original loan when the same `Idempotency-Key` is reused | `409` `no_unit_available`, `400` `invalid_request` with `issues` |
| `POST /api/loans/{loanId}/collect` | staff | `200` with the loan, now `collected`, with `collectedAt` and `collectedBy` | `404` `loan_not_found`, `409` `invalid_state` |
| `POST /api/loans/{loanId}/return` | staff | `200` with the loan, now `returned`; the unit is available again | `404` `loan_not_found`, `409` `invalid_state` (e.g. never collected) |
| `GET /api/loans` | student or staff | `200` with `{ "loans": [...] }`: staff see every reserved or collected loan, a student sees their own | |
| `GET /api/availability?modelIds=dm-001,dm-002` | student or staff | `200` with `{ "availability": { "dm-001": 2, … } }`. Called by the Catalogue Service with the user's token | `400` for no models, more than 50, or a malformed id |
| `GET /api/health` | none | `200` `{"status":"ok","service":"loan-service"}` | |
| `GET /api/ready` | none | `200` `{"status":"ready"}` when both containers answer within 5 seconds using the app's identity | `503` `not-ready` (the cause is logged) |

Any endpoint can answer `500` `internal_error` with a safe message; the real cause is in the logs.

```bash
curl -i -X POST "https://<loan-app>.azurewebsites.net/api/loans" \
  -H "Authorization: Bearer $STUDENT_TOKEN" -H "Idempotency-Key: key-alice-0001" \
  -H "Content-Type: application/json" -d '{"modelId":"dm-001"}'
curl -i -X POST "https://<loan-app>.azurewebsites.net/api/loans/<loanId>/collect" -H "Authorization: Bearer $STAFF_TOKEN"
```

## How the Code is Organised

Ports and adapters. Dependencies point inwards, and only `config` chooses adapters.

| Folder | Layer | What is in it |
|---|---|---|
| `src/domain` | Domain | `Device` and `Loan` with their status rules, validation and 48-hour due date (`device.ts`, `loan.ts`). Repository ports, error types, and `restore.ts` which re-validates stored data. No I/O, no Azure imports |
| `src/app` | Application | Use cases: `reserve-loan.ts`, `change-loan-status.ts` (collect and return), `list-loans.ts`, `count-available.ts`. Ports: `logger.ts`, `events.ts` |
| `src/auth` | Authentication | Token validation and role checks (`auth.ts`), cached Auth0 signing keys (`jwks.ts`). The same module as the Catalogue Service |
| `src/infra` | Infrastructure | Cosmos adapters for devices and loans, with separate stored-document types. `FakeEventPublisher` writes events to the log in place of Service Bus |
| `src/http` | HTTP edge | `endpoint.ts` checks the token and role, times the request, and turns failures into safe responses. One handler file per group of endpoints maps outcomes to status codes. Kept outside `src/functions` so it can be tested |
| `src/functions` | Entry points | The Azure Functions registrations |
| `src/config` | Composition root | `appServices.ts` builds the repositories and the token checker lazily from environment variables |
| `src/testing` | Test support | In-memory repositories and test-token signing, used only by the tests |
| `src/seed` | Tooling | Seeds 3 units for each of the 8 catalogue models (24 devices), safe to repeat |

## Concurrency and Idempotency

Reserving touches two Cosmos containers, so the service is built to be safe under contention:

- **No double booking.** A unit is claimed with an **ETag** check. If another request changed it first, the write is refused and the service tries the next unit. It re-reads up to three times, then answers `409`.
- **Safe retries.** `Idempotency-Key` plus a Cosmos **unique key** on `/idempotencyKey` (unique per student partition) means a repeated or double-submitted request creates one loan, never two.
- **Compensation.** If a unit is claimed but the loan cannot be saved, the unit is released again. If the release also fails, that is logged as an error (see Status).

- **Collect and return.** The loan changes first, guarded by its ETag; the device follows. Two staff clicking at once: one records it, the other gets the loan back unchanged. A repeated request answers `200` with the loan and changes nothing, and it repairs the device if an earlier attempt failed between the two writes.

Verified against real Cosmos in dev: six students competing for three units gave exactly three reservations, and five simultaneous requests with one key gave one loan.

## Data (Cosmos DB, database `loans-db`)

| Container | Partition key | Notes |
|---|---|---|
| `devices` | `/modelId` | One document per physical unit, with a status of available, reserved or on-loan |
| `loans` | `/studentId` | Unique key policy on `/idempotencyKey` (set at creation, cannot be added later) |

## Configuration

Environment variables only, with no defaults. A missing one fails with an error naming it.

| Variable | Meaning |
|---|---|
| `COSMOS_ENDPOINT` | Cosmos account endpoint |
| `COSMOS_DATABASE_ID` | `loans-db` |
| `COSMOS_DEVICES_CONTAINER_ID` | `devices` |
| `COSMOS_LOANS_CONTAINER_ID` | `loans` |
| `COSMOS_KEY` | Optional. Account key for local development and the seed script, held in the shell. **Not set in Azure**: the Function App's managed identity (Cosmos *Data Contributor* on `loans-db`) is used instead |
| `AUTH0_DOMAIN` | Tenant host only, e.g. `dev-xxxx.us.auth0.com` (no `https://`) |
| `AUTH0_AUDIENCE` | The Auth0 API identifier, `https://deviceloan.api` |

## Run It Against Your Own Cosmos Account

```bash
RG=<resource-group>; COSMOS=<account>; LOCATION=<region>
az group create --name $RG --location $LOCATION
az cosmosdb create --resource-group $RG --name $COSMOS --kind GlobalDocumentDB \
  --locations regionName=$LOCATION failoverPriority=0 isZoneRedundant=False \
  --capabilities EnableServerless --default-consistency-level Session
az cosmosdb sql database create -g $RG --account-name $COSMOS --name loans-db
az cosmosdb sql container create -g $RG --account-name $COSMOS --database-name loans-db \
  --name devices --partition-key-path '/modelId'
az cosmosdb sql container create -g $RG --account-name $COSMOS --database-name loans-db \
  --name loans --partition-key-path '/studentId' \
  --unique-key-policy '{"uniqueKeys":[{"paths":["/idempotencyKey"]}]}'

export COSMOS_KEY="$(az cosmosdb keys list -g $RG -n $COSMOS --type keys --query primaryMasterKey -o tsv)"
export COSMOS_ENDPOINT="$(az cosmosdb show -g $RG -n $COSMOS --query documentEndpoint -o tsv)"
export COSMOS_DATABASE_ID=loans-db COSMOS_DEVICES_CONTAINER_ID=devices COSMOS_LOANS_CONTAINER_ID=loans
npm run seed        # 24 device units
npm start           # http://localhost:7071
```

`npm start` also needs a `local.settings.json` containing `"FUNCTIONS_WORKER_RUNTIME": "node"` (git-ignored).

## Observability

One structured JSON log line per event, so each is a single row in Log Analytics. Every line of a request, events included, carries its `correlationId` (from the caller's `x-correlation-id` header, or a new one), which is also returned in the response header. The use case logs
through a logging port, so business code has no dependency on Azure.

| Event | Level | Meaning |
|---|---|---|
| `repo.created` | info | Which Cosmos host, database and container this instance uses (never the key) |
| `loan.reserved` | info | A loan was created |
| `loan.reserve.replayed` | info | Idempotent retry returned the original loan |
| `loan.reserve.conflict` | warning | Another request took the unit first (ETag refused) |
| `loan.reserve.unavailable` | info | No unit of that model is free |
| `loan.reserve.contention` | warning | Heavy contention: three rounds of conflicts, so the request answered `409` |
| `loan.reserve.compensated` | info | A claimed unit was released again |
| `loan.reserve.compensation_failed` | **error** | A unit may be stuck reserved: needs attention |
| `loan.collected`, `loan.returned` | info | Staff recorded a hand-over or a return |
| `loan.collect.conflict`, `loan.return.conflict` | warning | Another staff member changed the loan first; it was re-read |
| `loan.device.missing`, `loan.device.unexpected_state` | **error** | A loan's device could not be brought in line: needs attention |
| `event.published` | info | `FakeEventPublisher`: the event the Notification Service will consume |
| `event.publish_failed` | **error** | The change stands but its event was lost |
| `auth.rejected` | warning | A request was refused: `status` and a short `reason` (never the token) |
| `http.<endpoint>` | info or warning | One summary per request: status, outcome, `durationMs`, `userId` |
| `http.<endpoint>.failed` | error | Unexpected failure, with the cause. The caller gets a generic 500 |

## Deployment

`.github/workflows/build.yml` runs on every push and pull request: install, build, run the tests with
coverage, and package the exact build. On a push to `main` it then signs in to Azure with GitHub OIDC
(no stored password), deploys to the Test Function App, and smoke tests it: `/api/health` must answer
`200`, and availability and reservation without a token must answer `401`.

## Status

- Built and verified: domain rules, ports, Cosmos adapters, reserve, collect, return, loan lists, availability counts, Auth0 token and role checks, `FakeEventPublisher`, seed script, structured logging, 79 tests in CI, automatic deployment to Test.
- **Not yet done:** Service Bus (events are logged by `FakeEventPublisher`), `/ready`, correlation IDs, gated Staging.
- **Known limitation:** reserving writes two containers, which Cosmos cannot make atomic. If the process crashes between claiming a unit and saving the loan, the unit stays reserved with no loan. Ordinary failures are compensated, and a failed compensation is logged as an error. Reservation expiry or a reconciliation job would close the gap.
