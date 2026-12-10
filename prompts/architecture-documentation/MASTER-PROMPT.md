# Shreem-Lifestyle — Technical Architecture & Interview Preparation Documentation

## Objective

Create a comprehensive, implementation-grounded technical documentation set explaining how Shreem-Lifestyle works internally.

I have already conducted an architectural inspection (see the previous Interview Claim Verification Report). Since then, additional implementation changes have been made to address previously identified architectural and order lifecycle gaps.

Your task is to inspect the **current repository state**, verify the latest implementation, and produce a structured technical learning guide that enables me to understand, explain, and defend the system's architecture and engineering decisions in software engineering interviews.

This is not merely an architecture summary. Write it as a teaching document that progressively explains how the system works, why it was designed this way, how components interact, and what happens internally when operations execute.

## 1. Documentation Structure

Create the following documentation files:

```text
docs/
└── architecture/
    ├── Tech-arch.md
    ├── 01-system-overview.md
    ├── 02-postgresql-data-model.md
    ├── 03-schema-normalisation.md
    ├── 04-hono-modular-monolith.md
    ├── 05-domain-modules.md
    ├── 06-order-lifecycle.md
    ├── 07-inventory-and-concurrency.md
    ├── 08-payment-and-refund-workflows.md
    ├── 09-security-and-database-integrity.md
    └── 10-interview-preparation.md
```

Adjust the structure if the repository's actual architecture warrants it, but preserve the central `Tech-arch.md` entry point.

---

# 2. Detailed Documentation Requirements

## 01 — System Overview

Explain the complete system architecture.

Cover:

- React frontend and its responsibilities.
- Hono backend and its responsibilities.
- Supabase Auth and PostgreSQL.
- Supabase PostgREST and direct frontend database access.
- Razorpay payment integration.
- Resend email integration.
- Vercel and Cloud Run deployment architecture.
- Authentication and authorization flow.

Explain how these components communicate.

Include:
- System architecture diagram.
- Request lifecycle diagram.
- Deployment architecture diagram.
- Example of a real request travelling from frontend to backend to PostgreSQL and back.

Explain the distinction between the application layer, backend layer, database layer, and external integrations.

## 02 — PostgreSQL Data Model

Teach the current database schema.

Cover the important entities and their relationships:

- products
- product_variants
- colors
- sizes
- variant_inventory
- product_prices
- orders
- order_items
- refunds
- customer_profiles
- customer_addresses
- coupons
- reviews
- abandoned_carts

For each important table explain:

1. What problem it solves.
2. Why it exists independently.
3. Its important columns.
4. Primary and foreign keys.
5. Unique constraints and CHECK constraints.
6. Relationships with other entities.
7. Which application workflows interact with it.

Include an ER diagram showing the actual relationships.

Explain cardinality (one-to-one, one-to-many, many-to-many where applicable).

Do not document tables merely because they exist. Explain their role in the business domain.

## 03 — Schema Normalisation: Technical Deep Dive

This is one of the most important sections.

Teach me how the PostgreSQL data model was redesigned.

### A. Original schema

Explain the original design:

- products.sizes[]
- products.colors[]
- products.stock JSONB
- orders.items JSONB

Explain the problems with this approach:

- Repeating groups.
- Difficulty representing color-size combinations.
- Lack of relational integrity.
- Update anomalies.
- Difficult inventory operations.
- Weak referential integrity for order line items.

### B. Redesigned schema

Explain the new relational structure:

```text
products
   |
   v
product_variants
   |
   +---- colors
   |
   +---- sizes
   |
   v
variant_inventory
```

Explain how order_items relates to orders, products, and product_variants.

### C. Normal forms

Teach 1NF, 2NF, and 3NF using actual Shreem-Lifestyle tables.

For each normal form:

- Explain the theoretical concept in simple terms.
- Show how the original design violated or failed to adequately satisfy it.
- Show the actual redesign.
- Explain which functional dependencies are involved.
- Explain how the redesign prevents insertion, update, and deletion anomalies.

Be technically precise. Do not claim a normal form was achieved without examining the actual functional dependencies.

### D. Technical database mechanisms

Explain:

- Surrogate primary keys.
- Foreign keys and ON DELETE behaviour.
- Composite unique constraints.
- Canonical SKU generation.
- Immutable product and variant identity.
- Master data tables.
- Inventory separation.
- Snapshot columns in order_items.
- Intentional denormalisation.
- Remaining JSONB and array columns and why they exist.

### E. Migration strategy

Reconstruct the actual migration sequence.

Explain the expand-and-contract strategy:

1. Add new structures.
2. Backfill existing records.
3. Introduce relational constraints.
4. Switch application and RPC logic.
5. Verify compatibility.
6. Remove legacy structures.

Use actual migration filenames and explain the dependency order.

Explain why this approach is safer than directly replacing the old schema.

Include a before-versus-after ER/data model comparison.

## 04 — Hono Modular Monolith Architecture

This section must rigorously explain and defend the modular monolith claim.

First, inspect the current sibling backend repository and the frontend repository. Do not assume the previous architecture report still describes the current implementation.

Explain:

### A. What is a modular monolith?

Teach:

- Monolith versus microservices.
- Modular monolith versus traditional monolith.
- Deployment boundaries versus logical module boundaries.
- Domain separation.
- Coupling and cohesion.
- Shared database architecture.

Use Shreem-Lifestyle as the primary example.

### B. Actual backend structure

Explain:

- Hono application entry point.
- Application bootstrap.
- Route registration.
- Middleware.
- Authentication and authorization.
- Domain modules.
- Service/business logic.
- Database access.
- Shared utilities.
- Error handling.
- External service integrations.

Trace how a request enters Hono and reaches the relevant business logic.

### C. Why it qualifies as a modular monolith

Provide concrete implementation evidence for:

- Single deployable backend service.
- Domain-organised code.
- Module responsibilities.
- Shared runtime and database.
- Internal module communication.
- Dependency boundaries.
- Separation of HTTP concerns from business logic.

Inspect whether module boundaries are actually enforced or merely conventional.

If some modules still have direct database access or cross-domain dependencies, explain those honestly.

### D. Hybrid BaaS architecture

Explain why some frontend operations may communicate directly with Supabase PostgREST while privileged workflows pass through Hono.

Show:

- Which operations use Hono.
- Which operations use Supabase directly.
- How RLS protects direct database access.
- Why this does not automatically make the backend a microservices architecture.

Include architecture and request-flow diagrams.

## 05 — Domain Modules and Responsibilities

Identify every actual backend domain module.

At minimum investigate:

- Checkout and Orders.
- Catalog and Master Data.
- Inventory.
- Payments.
- Refunds.
- Customer and Authentication.
- Reviews.
- Cart and Abandoned Cart.
- Notifications.
- Configuration and Shared Infrastructure.

Adapt this list to the actual implementation.

For each domain module explain:

1. Business responsibility.
2. Why it is a separate module.
3. Routes and endpoints.
4. Important functions and services.
5. Database tables and RPCs it interacts with.
6. External integrations.
7. Dependencies on other modules.
8. Important business rules.

Include a module interaction diagram.

Trace at least one complete real workflow through multiple modules.

## 06 — Order Lifecycle Management

This is another critical section.

Explain the entire order lifecycle from creation to final completion.

Inspect the latest implementation, especially changes made after the previous architecture report.

### A. Order states

Identify the actual enum/status values.

Explain the meaning of each state and when it is entered.

### B. Transition enforcement matrix

Create an updated matrix containing:

| Transition | Initiating component | Enforcement layer | Validation mechanism | Invalid transition protection | Transactional behaviour |

Investigate every transition, including:

- Order creation → pending_payment.
- pending_payment → paid.
- paid → shipped.
- shipped → delivered.
- paid → cancelled.
- shipped → cancelled.
- Any additional transitions introduced in the latest implementation.

Do not reuse the old enforcement matrix without re-verification.

### C. Explain every transition technically

For each transition explain:

1. What triggers it.
2. Which frontend action or external event initiates it.
3. Which backend route/service/RPC processes it.
4. Which SQL statements execute.
5. Which validations run.
6. Which database constraints or triggers apply.
7. How concurrent requests are handled.
8. What happens if an operation fails.
9. Whether the operation is atomic.
10. Which side effects occur.

### D. Database state-machine enforcement

Inspect the latest implementation for:

- BEFORE UPDATE triggers.
- Transition validation functions.
- RPC-based transition mechanisms.
- Status history/audit records.
- Timestamp consistency.
- Role-based transition permissions.
- Restrictions against invalid or skipped states.

Explain exactly how these mechanisms work together.

Include a state transition diagram and distinguish permitted transitions from rejected transitions.

## 07 — Inventory and Concurrency

Explain how inventory works technically.

Cover:

- variant_inventory.
- Inventory initialisation.
- Atomic deduction.
- Inventory restoration.
- Administrative stock updates.
- Inventory validation.
- Order cancellation.
- Payment confirmation.

Explain the SQL pattern:

```sql
UPDATE variant_inventory
SET quantity = quantity - requested_quantity
WHERE variant_id = requested_variant
  AND quantity >= requested_quantity;
```

Explain:

- Atomicity.
- Row-level locking.
- Concurrent transactions.
- Race conditions.
- Overselling prevention.
- Transaction rollback.
- Idempotency.
- Why application-level stock checks alone are insufficient.

Use actual SQL and RPC implementations from the repository.

## 08 — Payment and Refund Workflows

Explain the complete Razorpay integration.

Cover:

- Order creation.
- Server-side pricing.
- Razorpay order generation.
- Payment signature verification.
- Webhook verification.
- Payment confirmation.
- mark_order_paid.
- Invoice number generation.
- Inventory deduction.
- Coupon usage.
- Email notifications.

Explain how browser verification and asynchronous webhooks safely converge.

For refunds, cover:

- Refund eligibility.
- Refund amount validation.
- Optimistic locking.
- Razorpay refund API.
- set_refund_status.
- Failure rollback.
- Duplicate refund protection.
- Relationship between refunds and order cancellation.

Include sequence diagrams for payment and refund workflows.

## 09 — Security and Database Integrity

Explain the security model.

Cover:

- Supabase Auth.
- JWT verification.
- Admin authorization.
- RLS policies.
- anon, authenticated, and service_role.
- SECURITY DEFINER RPCs.
- SET search_path = ''.
- Explicit schema qualification.
- EXECUTE privileges.
- Table and sequence ACLs.
- ALTER DEFAULT PRIVILEGES.
- Database constraints and triggers.

Explain why database-level enforcement is important even when frontend and backend validation already exist.

Reference actual security migrations and integration tests.

## 10 — Interview Preparation

Convert the technical documentation into an interview preparation resource.

Include:

### A. Explain the system in different time windows

Prepare answers for:

- 30-second architecture explanation.
- 2-minute architecture explanation.
- 5-minute deep technical walkthrough.

### B. Technical interview questions

Prepare at least 30 questions covering:

- PostgreSQL normalisation.
- Relational modelling.
- Functional dependencies.
- Database constraints.
- Migration strategy.
- Modular monolith architecture.
- Domain-driven design concepts.
- Hono request processing.
- Order state machines.
- Atomic transactions.
- Concurrency.
- Idempotency.
- Razorpay webhooks.
- Refund processing.
- RLS and database security.

### C. Answer format

For every question provide:

1. Short interview-ready answer.
2. Deeper technical explanation.
3. Actual implementation reference.
4. Likely follow-up question.
5. What I should avoid claiming.

### D. Architecture trade-offs

Explain important decisions:

- Why PostgreSQL instead of a NoSQL database?
- Why relational variants instead of arrays/JSONB?
- Why separate inventory from product variants?
- Why use atomic RPCs?
- Why a modular monolith instead of microservices?
- Why retain some direct Supabase access?
- Why retain snapshot columns in order_items?
- Why use idempotent payment processing?
- Why enforce critical invariants at the database layer?

Answers must explain trade-offs rather than simply asserting that one approach is better.

---

# 3. MASTER FILE — Tech-arch.md

This is the most important integration requirement.

`Tech-arch.md` must be the central technical architecture document and the first file someone should read.

It must contain:

1. Project overview.
2. Architecture at a glance.
3. System architecture diagram.
4. Frontend/backend/database/external integration responsibilities.
5. Modular monolith explanation.
6. Domain module overview.
7. PostgreSQL data model overview.
8. Normalisation summary.
9. Order lifecycle overview.
10. Payment and inventory workflow overview.
11. Security architecture.
12. Key engineering decisions and trade-offs.
13. Links to all detailed documentation files.
14. Suggested reading order.

Do not simply paste the other files into Tech-arch.md.

It should be a coherent, standalone architectural overview that links to deeper explanations where necessary.

---

# 4. Teaching and Writing Requirements

The primary audience is me: a developer preparing to explain my own project in interviews.

Assume I understand basic programming and SQL but want to deeply understand the architecture and implementation decisions.

Follow these rules:

- Explain concepts before introducing implementation details.
- Start with simple explanations and progressively introduce technical depth.
- Use actual Shreem-Lifestyle examples instead of generic textbook examples.
- Explain why something exists, not just what it does.
- Show actual code snippets and SQL from the repository.
- Explain code execution step by step.
- Define technical terminology when first introduced.
- Use Mermaid diagrams for architecture, entity relationships, sequence flows, and state machines.
- Explain important transaction boundaries.
- Clearly distinguish application validation from database enforcement.
- Explain failure scenarios and rollback behaviour.
- Explain concurrency where relevant.
- Include file paths and line references for every important implementation claim.
- Explain historical implementation changes when they clarify architectural decisions.

Avoid:
- Generic textbook explanations disconnected from the codebase.
- Unsupported architectural claims.
- Repeating the same explanation across every file.
- Treating planned functionality as implemented.
- Excessive bullet-point summaries without teaching the underlying mechanics.

A useful pattern for important concepts:

**Concept → Problem → Shreem implementation → Execution flow → Why this design → Trade-offs → Interview explanation.**

---

# 5. Accuracy and Verification Rules

The previous Interview Claim Verification Report is historical context, NOT ground truth for the current implementation.

You MUST:

1. Inspect the latest frontend repository.
2. Inspect the current sibling `shreem-backend` repository.
3. Inspect all relevant Supabase migrations.
4. Inspect current RPCs, functions, triggers, constraints and RLS policies.
5. Inspect the latest integration tests.
6. Trace real execution paths instead of relying on filenames or comments.
7. Identify code that is unused, deprecated, or retained only for rollback.
8. Re-evaluate every previously identified architecture and lifecycle gap.
9. Compare previous and current implementations where useful.

For every important claim, provide a file path and line reference.

Where the implementation cannot be verified, explicitly label it as unverified.

Do not modify application code, migrations, database state, or runtime configuration.

Only create or modify the requested documentation files.

---

# 6. Final Quality Check

Before finishing:

- Verify every internal documentation link.
- Ensure Tech-arch.md links to every detailed document.
- Check Mermaid diagrams for syntactic correctness.
- Check that state diagrams match actual permitted transitions.
- Check that normalisation explanations are technically accurate.
- Check that the modular monolith explanation is supported by current code.
- Ensure no outdated claims from the previous report survive.
- Ensure the documentation is understandable without having to inspect source code constantly.

## Final Deliverable

A complete technical architecture learning guide under `docs/architecture/`, with `Tech-arch.md` as the central entry point.

The end goal is that after reading these documents, I can independently:

- Draw the system architecture on a whiteboard.
- Explain why the backend qualifies as a modular monolith.
- Explain every domain module and its responsibilities.
- Walk through an order from creation to delivery or cancellation.
- Explain exactly where each state transition is enforced.
- Explain the PostgreSQL normalisation process with functional dependencies and SQL examples.
- Explain atomic inventory operations and concurrency control.
- Defend payment idempotency and refund processing.
- Justify the major architectural and database design decisions.
- Answer technical follow-up questions without relying on memorised terminology.