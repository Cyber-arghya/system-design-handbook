---
title: "The Relational Model & Normalization"
description: "Relational tables, keys, constraints, 1NF to BCNF normalization, denormalization trade-offs, join types, and UUID vs bigint primary keys."
---

# The Relational Model & Normalization

> Database schema bhalo na hole bhalo code o system bachate pare na — bhul key choice ba unnormalized table 6 mash porei data corruption ar 10x slow query niye ashe. Ei module e amra relational modeling, normalization (1NF theke BCNF), denormalization trade-off, join types, ar UUID vs bigint key strategy deep dive korbo.

**Prerequisites:** [What Is System Design?](/track-01-foundations/01-what-is-system-design) · [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce startup er prothom backend engineer. Release er tara-huro te apni shob data ekta giant flat table `orders_flat` e rekhe dilen: `order_id`, `customer_name`, `customer_email`, `customer_phone`, `shipping_address`, `product_ids` (comma-separated string jemon `"101,204,509"`), `product_names`, ar `total_amount`. Prothom 1,000 order e shob thik chilo. Kintu 500,000 order howar por ki ki bhenge porlo?

- **Update anomaly:** Ekjon customer tar phone number change korlo. Tar 42 ta purono order row ache — apni 41 ta update korlen, 1 ta miss hoye gelo. Ekhon database er bhitorei ek-i manush er duita alada phone number.
- **Insert anomaly:** Apni ekta notun product catalog e add korte chan, kintu keu ekhono oita order kore nai. Flat table e order chhara product insert korar kono jayga-i nai.
- **Delete anomaly:** Ekjon customer er ekmatro cancelled order delete korlen — shathe shathe oi customer er ar oi rare product er last record tao database theke muchhe gelo.
- **Silent data corruption:** Ekta microservice negative quantity (`-3`) insert kore dilo, arekta service duplicate email diye duita account banai fello, karon validation shudhu application code e chilo — database e kono constraint chilo na.

Ekta simple analogy bhabun: ekta university library jodi protiti book checkout slip e boi er full publisher headquarters address ar author er full biography bar bar likhto, tahole publisher office shift korle 50,000 slip edit korte hoto. Tar bodole library alada **Authors**, **Books**, ar **Members** register rakhe, ar checkout slip e shudhu `book_id` ar `member_id` lekhe.

Eta-i **relational model** (1970 shale E. F. Codd er mathematical set theory er upor toiri). Relational database (PostgreSQL, MySQL, MariaDB, SQL Server) aj-o 90% backend system er default system of record — Stripe er payment ledger theke GitHub er repository metadata, bKash er transaction record theke airline reservation porjonto. Karon relational model apnake **schema-on-write guarantees**, declarative SQL, strong referential integrity, ar ACID transactions dey ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)). Ar kokhon NoSQL bhalo fit hobe, sheta amra [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape) e compare korbo.

## 2. Architecture & Visual Diagram

Nicher Entity-Relationship Diagram (ERD) ta ekta production-ready, 3NF-normalized e-commerce schema dekhay — shathe ekta intentional historical snapshot column (`unit_price_cents`) jate product er price pore change holeo purono invoice corrupt na hoy.

```mermaid
erDiagram
  CUSTOMERS ||--o{ ORDERS : places
  ORDERS ||--|{ ORDER_ITEMS : contains
  PRODUCTS ||--o{ ORDER_ITEMS : referenced_by
  CATEGORIES ||--o{ PRODUCTS : classifies

  CUSTOMERS {
    bigint id PK
    uuid public_id UK
    text email UK
    text full_name
    timestamptz created_at
  }

  CATEGORIES {
    bigint id PK
    text slug UK
    text name
  }

  PRODUCTS {
    bigint id PK
    bigint category_id FK
    text sku UK
    text name
    bigint price_cents
    int stock_qty
  }

  ORDERS {
    bigint id PK
    uuid public_id UK
    bigint customer_id FK
    text status
    bigint total_cents
    jsonb shipping_address_snapshot
    timestamptz created_at
  }

  ORDER_ITEMS {
    bigint id PK
    bigint order_id FK
    bigint product_id FK
    int quantity
    bigint unit_price_cents
  }
```

**Diagram walkthrough:**

- **`CUSTOMERS` ar `ORDERS` (`||--o{` — one-to-many):** Ekjon customer 0 ba tar beshi order dite pare, kintu protiti order exactly ekjon customer er (`customer_id FK`).
- **`ORDERS` ar `ORDER_ITEMS` (`||--|{` — one-to-many, mandatory):** Ekta order e kompokkhe ekta line item thake. Many-to-many relationship (`ORDERS` ↔ `PRODUCTS`) directly table e rakha jay na, tai `ORDER_ITEMS` holo **junction (join) table**.
- **Dual-key pattern:** `CUSTOMERS` ar `ORDERS` e internal join ar foreign key er jonno compact `bigint id PK` ache, ar public API/URL e expose korar jonno `uuid public_id UK` ache — jate keo sequential ID guess kore record enumerate korte na pare.
- **Controlled denormalization:** `ORDER_ITEMS.unit_price_cents` ar `ORDERS.shipping_address_snapshot` intentional copy. Product er dam porobortite 1,200 taka theke 1,500 taka holeo purono order er receipt 1,200 taka-i dekhabe.

## 3. Deep Dive & Working Mechanism

### 3.1 The Relational Model: Tables, Tuples, Domains, and NULL Semantics

Relational theory te kichu formal naam ache jegulo SQL engineering e everyday terminology te map hoy:

| Relational theory term | SQL / PostgreSQL term | Meaning |
|---|---|---|
| Relation | Table | Same structure er row gulor collection |
| Tuple | Row / Record | Ekta single entity instance (jemon ekjon customer) |
| Attribute | Column | Entity er ekta property (jemon `email`) |
| Domain | Data type + Constraints | Allowed value set (jemon `bigint CHECK (price_cents >= 0)`) |
| Degree | Column count | Table e koyta column ache |
| Cardinality | Row count | Table e koyta row ache |

Dui ta subtle mechanism protiti backend engineer er mathay rakha dorkar:

1. **Set vs Bag semantics:** Mathematical relation ekta **set** (duplicate tuple allowed na, row er kono guaranteed order nai). SQL table by default ekta **multiset (bag)** — primary key ba unique constraint na dile duplicate row dhukte pare. Ar `ORDER BY` chhara SQL query kono deterministic row order guarantee kore na, karon PostgreSQL er MVCC update ba parallel sequential scan row er physical position palte dey.
2. **Three-Valued Logic (`NULL` semantics):** SQL e `NULL` mane zero ba empty string na — `NULL` mane **"unknown / missing"**. Tai SQL binary logic (`TRUE`/`FALSE`) na, **three-valued logic** (`TRUE`, `FALSE`, `UNKNOWN`) follow kore:
   - `NULL = NULL` er result `UNKNOWN` (falsy in `WHERE` clause), `TRUE` na!
   - `NULL != 'paid'` er result o `UNKNOWN`. Tai `WHERE status != 'paid'` likhle `status IS NULL` row gulo silently disappear kore jay.
   - Safe comparison er jonno always `IS NULL`, `IS NOT NULL`, ba `IS DISTINCT FROM` use korun (`status IS DISTINCT FROM 'paid'` `NULL` row gulo ke include kore).

### 3.2 Keys: Primary, Foreign, Composite, Natural, and Surrogate

Key holo relational model er backbone — eta guarantee kore jekono row ke unambiguously identify kora jabe ar table gulor moddhe relationship intact thakbe.

- **Superkey:** Column er jekono set ja protiti row ke uniquely identify kore (jemon `(id)`, `(id, email)`, `(email, full_name)`).
- **Candidate Key:** Minimal superkey — kono column bad dile ar uniqueness thake na (jemon `id`, `public_id`, `email`).
- **Primary Key (PK):** Candidate key gulor moddhe ekta ke table er primary identifier hisebe choose kora hoy. Automatic `NOT NULL` + `UNIQUE` + B-tree index create hoy.
- **Alternate Key:** Baki candidate key gulo, jegulo `UNIQUE` constraint diye enforce kora hoy (jemon `email` ba `sku`).
- **Composite Key:** Ekadhik column mile ekta key, jemon junction table e `(order_id, product_id)`. Eta naturally guarantee kore ekta order e same product duibar duplicate row hisebe dhukbe na.
- **Foreign Key (FK):** Ekta table er column (ba column set) ja onno table er `PRIMARY KEY` ba `UNIQUE` column ke reference kore — etake bole **referential integrity**.

Foreign key define korar shomoy `ON DELETE` policy khub carefully choose korte hoy:

- `ON DELETE RESTRICT` / `NO ACTION` (default): Parent row delete kora jabe na jotokkhon child row ache. Financial ar audit data er jonno eta safest.
- `ON DELETE CASCADE`: Parent delete korle shob child row automatic delete hoy. Chhoto private sub-resource (jemon `user_sessions`) er jonno okay, kintu `customers -> orders` e `CASCADE` dewa khub dangerous — ekta accidental delete millions of row lock kore wipe kore dite pare.
- `ON DELETE SET NULL`: Parent delete hole child row thakbe kintu FK column `NULL` hoye jabe (jemon `assigned_agent_id` when a support agent leaves).

**Critical PostgreSQL rule:** PostgreSQL `PRIMARY KEY` ar `UNIQUE` column e automatic B-tree index banay, kintu **FOREIGN KEY column e automatic index banay na**. Parent table theke row delete ba PK update korle Postgres child table e FK check kore — index na thakle puro child table sequential scan hoy! Index internals ar FK indexing strategy er full breakdown [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) e ache.

**Natural Key vs Surrogate Key:**

- **Natural key** holo domain er bhitorei exist kora meaningful value — jemon ISO-3166 country code (`'BD'`, `'US'`), ISO-4217 currency code (`'BDT'`, `'USD'`), ba book ISBN. Chhoto, immutable, universally standardized lookup table e natural key darun kaaj kore (join chharai `'USD'` pora jay).
- **Surrogate key** holo system-generated meaningless identifier (`bigint` identity ba `uuid`). Mutable domain entity (`users`, `orders`, `products`) er jonno **always surrogate key use korun**. Keno? Customer er `email` change hoy, national ID privacy-regulated PII ar kokhono re-issue hoy, ar string natural key (30–80 bytes) protiti foreign key ar index ke bloated kore tole.

### 3.3 Constraints: The Database as the Last Line of Defense

Junior engineer ra prai bole: *"Amra toh TypeScript / Zod diye API layer e validation korchi, database e constraint abar keno?"* Production e 3 ta karone app-only validation fail kore:

1. **Multiple writers:** 1 bochor por ekta background worker, ekta admin dashboard, ba ekta data migration script directly DB te write korbe — shei code apnar API validator bypass korbe.
2. **Concurrency races:** Duita parallel request same `email` check korlo (`SELECT` bollo nai), tarpor duijonei `INSERT` korlo. DB `UNIQUE` constraint chhara duplicate row dhuke jabe.
3. **Human error:** On-call e hotfix SQL script chalate giye bhul value write howa theke constraint bachay.

PostgreSQL 16 e 6 ta core constraint weapon ache:

1. `NOT NULL` — missing required value atkay.
2. `UNIQUE` — duplicate atkay. Watch out for `NULL`: standard SQL e duita `NULL` equal na, tai ekta nullable `UNIQUE` column e multiple `NULL` dhukte pare. PostgreSQL 15+ e `UNIQUE NULLS NOT DISTINCT` use korle maximum ekta `NULL` allow hoy.
3. `CHECK` — arbitrary row-level business invariant enforce kore (jemon `CHECK (stock_qty >= 0)`, `CHECK (ends_at > starts_at)`).
4. `PRIMARY KEY` & `FOREIGN KEY` — entity identity ar cross-table referential integrity.
5. `EXCLUDE` — PostgreSQL er superpower! GiST index use kore cross-row overlap atkay, jemon ekta hotel room ba meeting room same time range e duibar book howa database level ei impossible kore dey (`EXCLUDE USING gist (room_id WITH =, during WITH &&)`).
6. `GENERATED ALWAYS AS (...) STORED` — derived column ke source column er sathe always consistent rakhe (jemon `line_total_cents = quantity * unit_price_cents`).

Live production table e notun constraint add korar shomoy `ALTER TABLE ... ADD CONSTRAINT ... NOT VALID;` tarpor `ALTER TABLE ... VALIDATE CONSTRAINT ...;` use korle long `ACCESS EXCLUSIVE` lock erano jay — ei zero-downtime pattern gulo detail e [Schema Design Patterns & Zero-Downtime Migrations](/track-04-relational-databases/06-schema-design-and-migrations) e ache.

### 3.4 Normalization Step-by-Step: 1NF to BCNF

Normalization holo table structure ke systematically decompose korar process jate **data redundancy** ar **insert/update/delete anomalies** eliminate hoy. Progression ta ekta clean pipeline er moto:

```mermaid
flowchart LR
  UNF["0NF Unnormalized (repeating groups)"] --> NF1["1NF (atomic values + primary key)"]
  NF1 --> NF2["2NF (no partial dependencies)"]
  NF2 --> NF3["3NF (no transitive dependencies)"]
  NF3 --> BCNF["BCNF (every determinant is a superkey)"]
```

Amra ekta concrete university enrollment example diye protiti step dekhi.

#### Starting Point: Unnormalized (0NF)

| student_id | student_name | courses_and_depts |
|---|---|---|
| 101 | Rahim | CS101 (Algorithms, CSE, Bldg A), MATH201 (Linear Algebra, Math, Bldg B) |
| 102 | Karim | CS101 (Algorithms, CSE, Bldg A) |

Ekhane `courses_and_depts` ekta repeating group — SQL diye filter, index, ba update kora nightmare.

#### First Normal Form (1NF): Atomic Values & Primary Key

**Rule:** Protiti cell e single atomic value thakbe (no comma-separated lists, no repeating columns like `course_1`, `course_2`, `course_3`), ar protiti row uniquely identifiable hobe.

Composite PK = `(student_id, course_id)`:

| student_id | course_id | student_name | course_title | dept_id | dept_building | grade |
|---|---|---|---|---|---|---|
| 101 | CS101 | Rahim | Algorithms | CSE | Bldg A | A |
| 101 | MATH201 | Rahim | Linear Algebra | MATH | Bldg B | B+ |
| 102 | CS101 | Karim | Algorithms | CSE | Bldg A | A- |

**Ki baki ache?** `student_name` protiti enrollment e repeat hocche; `course_title` protiti student e repeat hocche.

#### Second Normal Form (2NF): Eliminate Partial Dependencies

**Rule:** Table 1NF e thakbe + kono non-key column composite primary key er **ekta ongsher (partial)** upor depend korbe na.

Check functional dependencies (`->` mane "determines"):
- `student_id -> student_name` (depends only on `student_id`, NOT full PK `(student_id, course_id)` — **partial dependency!**)
- `course_id -> course_title, dept_id, dept_building` (depends only on `course_id` — **partial dependency!**)
- `(student_id, course_id) -> grade` (depends on the **full** PK — valid!)

**Fix:** Split into three tables:
1. `students(student_id PK, student_name)`
2. `courses(course_id PK, course_title, dept_id, dept_building)`
3. `enrollments(student_id FK, course_id FK, grade, PK(student_id, course_id))`

Note: Kono table er primary key single column hole (jemon `id bigint PK`) ar sheta 1NF e thakle, sheta automatically 2NF satisfied kore — karon single column er partial subset howa shombhob na.

#### Third Normal Form (3NF): Eliminate Transitive Dependencies

**Rule:** Table 2NF e thakbe + kono non-key column onno non-key column er upor depend korbe na (`PK -> X -> Y` allowed na). Famous mnemonic: *"Every non-key attribute must depend on the key, the whole key, and nothing but the key."*

Upor er `courses` table ta check korun:
- `course_id -> dept_id`
- `dept_id -> dept_building` (transitive dependency! `dept_building` directly `course_id` er property na, eta `dept_id` er property).

Jodi CSE department `Bldg A` theke `Bldg D` te shift kore, 60 ta course row update korte hobe — update anomaly!

**Fix:** Extract `departments`:
1. `departments(dept_id PK, dept_building)`
2. `courses(course_id PK, course_title, dept_id FK)`

Ekhon `Bldg A -> Bldg D` change korte exactly **1 ta row** update korte hobe.

#### Boyce-Codd Normal Form (BCNF): Every Determinant Must Be a Superkey

3NF prai shob practical case handle kore, kintu ekta subtle edge case e fail kore: **overlapping composite candidate keys**.

**Rule (BCNF):** Protiti non-trivial functional dependency `X -> Y` er jonno `X` oboshshoi table er ekta **superkey** hote hobe.

Example: `course_assignments(student_id, subject, instructor_id)` with two business rules:
1. Ekjon student ekta subject er jonno exactly ekjon instructor pay: `(student_id, subject) -> instructor_id`.
2. Protiti instructor shudhu **ekta** subject poran: `instructor_id -> subject`.

Ekhane candidate keys holo `(student_id, subject)` ar `(student_id, instructor_id)`. Lokkho korun: `instructor_id -> subject` dependency te right-hand side (`subject`) ekta prime attribute (candidate key er part), tai 3NF ei table ke pass kore dey! Kintu `instructor_id` ekta superkey na (ekjon instructor onek student ke poran). Result:
- **Delete anomaly:** Dr. Hasan er last student drop korle Dr. Hasan kon subject poran shei fact tao haraye jabe.
- **Update anomaly:** Dr. Hasan subject change korle tar shob student row update korte hobe.

**BCNF Fix:** Split along the violating determinant `instructor_id -> subject`:
1. `instructor_subjects(instructor_id PK, subject)`
2. `student_instructors(student_id, instructor_id FK, PK(student_id, instructor_id))`

Note: BCNF decompose korle majhe majhe ekta cross-table business rule enforce kora kothin hoy (dependency preservation harate pare — ekhane "student takes each subject at most once" check korte join lage). Tai 4NF/5NF (multi-valued & join dependencies) khub rare; 99% OLTP system **3NF or BCNF** e thame.

### 3.5 Denormalization: When and How to Break the Rules Safely

Database design er golden rule: **"Normalize until it hurts, denormalize until it works."**

3NF/BCNF write consistency ar storage efficiency maximize kore, kintu high-scale read path e khoroch barate pare. Dhorun ekta social feed ba order history API protiti request e 6 ta normalized table join kore (50M rows each) — p99 latency 18ms theke 420ms e jump korte pare, ar CPU saturation e DB choke korbe.

Tokhon blindly shob flatten na kore **4 ta disciplined denormalization pattern** use korun:

1. **Immutable Point-in-Time Snapshots:** `order_items.unit_price_cents` ba `orders.shipping_address_snapshot`. Eta ashole performance hack na — eta domain correctness. Historical invoice kokhono current catalog table theke join kore calculate kora uchit na.
2. **Precomputed Aggregates / Summary Columns:** `posts.comment_count` ba `orders.total_cents`. Protiti feed render e `SELECT COUNT(*) FROM comments WHERE post_id = $1` chalano expensive. Tar bodole same transaction e `comment_count = comment_count + 1` update kora hoy (high contention hot row hole async batching/queue use kora hoy).
3. **Materialized Views:** Heavy reporting/analytics query (jemon daily GMV by category) precompute kore disk e store kora, ar `REFRESH MATERIALIZED VIEW CONCURRENTLY` diye schedule onujayi update kora.
4. **Dedicated Read Models / Caching:** Read workload extreme hole relational write model ke 3NF e clean rekhe alada read projection ba cache layer toiri kora ([Caching Strategies](/track-07-caching/02-caching-strategies), [CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)).

Protiti denormalized column er daam ache: **write amplification** (ekta event e multiple jaygay update) ar **drift risk** (ekta code path update bhule gele summary column ar source of truth mismatch hoye jay). Tai denormalize korar age always **proper indexing** try korun ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).

### 3.6 Join Types & Relational Algebra in Practice

Normalized schema mane data multiple table e spread thake — ar query time e **JOIN** diye data recombine kora hoy. Dhorun `customers` table e 1,000 row ache ar `orders` table e 500 row ache (tar moddhe 480 ta valid customer er, ar 20 ta legacy orphan/guest order jekhane `customer_id IS NULL`):

| Join Type | Returns | Example Row Count Intuition | Primary Use Case |
|---|---|---|---|
| `INNER JOIN` | Shudhu matching pairs | 480 rows | Active orders with valid customer details |
| `LEFT [OUTER] JOIN` | Shob left rows + matching right (na mille `NULL`) | 1,000+ rows (multi-order customers repeat) | Show all customers including those with 0 orders |
| `LEFT JOIN ... WHERE r.id IS NULL` | Left Anti-Join (left rows with NO match) | Customers with 0 orders | Churn / win-back campaign targeting |
| `RIGHT [OUTER] JOIN` | Shob right rows + matching left | 500 rows | Mirror of `LEFT JOIN` (rewrite as `LEFT JOIN` for clarity) |
| `FULL OUTER JOIN` | Shob left + shob right, unmatched side `NULL` | All customers + 20 orphan orders | Financial reconciliation between two ledgers |
| `CROSS JOIN` | Cartesian product (every pair) | `1,000 * 500 = 500,000` rows | Generating date x store reporting grids |
| `SELF JOIN` | Table joined to itself via alias | Varies by hierarchy depth | Org charts (`employee.manager_id -> employee.id`) |
| `LATERAL JOIN` | Correlated subquery evaluated per outer row | Up to `N * K` (e.g. top 3 per customer) | Top-N per group without full table window scan |

**Dui ta subtle SQL trap:**

- **`LEFT JOIN` filter placement:** Filter jodi `WHERE orders.status = 'paid'` e lekhen, tahole `orders` er `NULL` row gulo drop hoye `LEFT JOIN` silently `INNER JOIN` e convert hoye jay! Non-matching customer der rakhte hole filter ta `ON` clause e dite hobe: `LEFT JOIN orders o ON o.customer_id = c.id AND o.status = 'paid'`.
- **Join fan-out (Cartesian explosion):** Ekta query te `orders` er sathe `order_items` ar `order_payments` duita one-to-many table eksathe join korle `SUM(order_items.line_total_cents)` multiplied hoye jabe (jodi ekta order e 2 ta payment ar 3 ta item thake, 6 ta row toiri hobe!). Solution: aggregate separately in CTEs or subqueries before joining.

Database query planner runtime e kon physical join algorithm choose kore (**Nested Loop**, **Hash Join**, ba **Merge Join**), sheta [Query Planning & Optimization](/track-04-relational-databases/05-query-optimization) e detail e cover kora ache.

### 3.7 Primary Key Strategy: `bigint` vs UUIDv4 vs UUIDv7

Primary key type select kora database design er shobcheye high-leverage, hard-to-reverse decision gulor ekta. Cholo concrete bytes ar B-tree mechanics diye compare kori (PostgreSQL 16, 8 KB page size).

#### 1. Never Use 32-Bit `INT` / `SERIAL` for Growing Tables

Signed 32-bit `INT` er maximum value `2,147,483,647` (~2.14 billion). High-volume event, order, ba log table e 1,000 inserts/sec hole **24 dine** overflow hoye jabe — production e `integer out of range` error diye shob write stop hoye jay! `BIGINT` (`GENERATED ALWAYS AS IDENTITY`) 8 bytes ney ar max value `9.22 * 10^18` (~292 million years at 1 billion inserts/sec). Day one thekei `BIGINT` use korun.

#### 2. Storage & Index Amplification (`bigint` vs `uuid`)

- `bigint` = **8 bytes**.
- `uuid` (native Postgres `uuid` type) = **16 bytes** (2x larger). *Kokhono* `VARCHAR(36)` e UUID store korben na — oita 37 bytes ney ar string collation overhead add kore.

Ekhane ekta crucial engine difference ache:
- **PostgreSQL:** Heap tables are unclustered; secondary indexes point to the 6-byte physical heap tuple ID (`ctid`), NOT the primary key. Tobuo `uuid` use korle (a) primary key B-tree index 2x boro hoy, ar (b) protiti child table er **foreign key column + FK B-tree index** 8 bytes er bodole 16 bytes store kore. 100M row er ekta `orders` table + 3 ta child table (`order_items`, `payments`, `shipments`) te `uuid` PK ar FK gulo easily **4–6 GB extra disk & RAM** consume kore, jeta `shared_buffers` e hot working set komiye dey.
- **MySQL (InnoDB):** Tables are **clustered by the primary key**, tai *protiti* secondary index leaf entry te full primary key copy thake! 5 ta secondary index thakle 16-byte UUID (ba 36-byte string) protiti index ke heavily bloat kore.

#### 3. B-Tree Locality & Write Amplification: UUIDv4 vs UUIDv7

Random **UUIDv4** (122 random bits) ar sequential **`bigint` / UUIDv7** er moddhe write performance difference dramatic ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)):

1. **`bigint` Identity / UUIDv7 (Sequential):** Notun row gulo B-tree er **rightmost leaf page** e append hoy. Rightmost page always RAM (`shared_buffers`) e hot thake, page fill factor ~90% hoy, page split khub kom, ar WAL (Write-Ahead Log) e Full-Page Writes minimal.
2. **UUIDv4 (Random):** Protiti insert B-tree er random ekta leaf page hit kore. Index RAM er cheye boro hoye gele (jemon 100M+ rows, ~4 GB PK index) prai protiti insert random disk read trigger kore, 50% average page fill factor e frequent page split hoy, ar checkpoint er por protiti dirty page er jonno 8 KB WAL Full-Page Write generate hoy. Benchmarks e UUIDv4 heavy write workload e throughput **3x–10x** drop korte pare ar index size 35–50% bloat hoy.

**UUIDv7 (RFC 9562, standardized 2024)** ei problem er modern solution:

- First **48 bits:** Unix epoch timestamp in milliseconds (monotonically increasing!).
- Next **4 bits:** Version (`0111` = 7).
- Remaining **74 bits** (minus 2 variant bits): cryptographically random (plus optional monotonic sub-ms counter).

Result: Globally unique, client/service-side generate kora jay (DB round-trip chhara, distributed system ar sharding friendly — [Unique ID Generation at Scale](/track-09-distributed-systems/11-unique-id-generation)), ar B-tree te nearly `bigint` er moto sequential insert locality dey!

#### 4. Security & ID Enumeration

Sequential `bigint` (`/api/v1/invoices/10421`) public API te expose korle dui ta risk ashe: (1) competitor bujhe jay apnar daily order volume koto, ar (2) broken authorization thakle attacker loop chaliye `10422, 10423...` scrape korte pare (IDOR — [Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)). Note: UUID authorization er replacement na (access control always lagbe), kintu enumeration surface bondho kore.

**Industry-standard 2025+ choices:**
- **Single-region OLTP monolith / modular monolith:** **Dual-key pattern** — internal `id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY` (fast joins, compact FKs) + `public_id uuid UNIQUE NOT NULL` (API exposure).
- **Distributed / multi-region / client-generated IDs:** **UUIDv7** as primary key (native `uuid` type).

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Normalized Production E-Commerce Schema (PostgreSQL 16)

Nicher schema ta 3NF follow kore, dual-key strategy use kore, DB-level invariants enforce kore, historical price/address snapshot preserve kore, ar explicit foreign key index create kore.

```sql
-- schema.sql — Production PostgreSQL 16 e-commerce schema (3NF + controlled snapshots)

-- Enable btree_gist if using exclusion constraints for non-overlapping reservations
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE customers (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id   UUID NOT NULL UNIQUE, -- Generated as UUIDv7 in app or pg_uuidv7 extension
  email       TEXT NOT NULL,
  full_name   TEXT NOT NULL CHECK (length(trim(full_name)) >= 2),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enforce case-insensitive email uniqueness at the database layer
CREATE UNIQUE INDEX uq_customers_email_lower ON customers (lower(email));

CREATE TABLE categories (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  name        TEXT NOT NULL
);

CREATE TABLE products (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id  BIGINT NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  sku          TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  price_cents  BIGINT NOT NULL CHECK (price_cents >= 0), -- Integer minor units avoid float rounding bugs
  stock_qty    INT NOT NULL CHECK (stock_qty >= 0),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- PostgreSQL does NOT auto-index foreign keys; index every FK used in joins or parent deletes
CREATE INDEX idx_products_category_id ON products (category_id);

CREATE TABLE orders (
  id                         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id                  UUID NOT NULL UNIQUE,
  customer_id                BIGINT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  status                     TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled')),
  total_cents                BIGINT NOT NULL CHECK (total_cents >= 0), -- Denormalized order total
  shipping_address_snapshot  JSONB NOT NULL, -- Intentional point-in-time snapshot
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Composite index supports both FK lookups and "latest orders for customer" queries
CREATE INDEX idx_orders_customer_created ON orders (customer_id, created_at DESC);

CREATE TABLE order_items (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id          BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  product_id        BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity          INT NOT NULL CHECK (quantity > 0),
  unit_price_cents  BIGINT NOT NULL CHECK (unit_price_cents >= 0), -- Price frozen at checkout time
  line_total_cents  BIGINT GENERATED ALWAYS AS (quantity * unit_price_cents) STORED,
  -- Prevent the same product appearing twice in one order; update quantity instead
  CONSTRAINT uq_order_items_order_product UNIQUE (order_id, product_id)
);

CREATE INDEX idx_order_items_product_id ON order_items (product_id);

-- Bonus: PostgreSQL EXCLUSION constraint prevents double-booked warehouse dock slots atomically
CREATE TABLE dock_reservations (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dock_id    INT NOT NULL,
  slot       TSTZRANGE NOT NULL CHECK (NOT isempty(slot)),
  order_id   BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT excl_dock_no_overlap EXCLUDE USING gist (dock_id WITH =, slot WITH &&)
);
```

Ei schema te koyekta production best practice lokkho korun:

- **Integer minor units (`price_cents BIGINT`):** Taka/Dollar kokhono `FLOAT`/`DOUBLE` e rakhben na — IEEE 754 floating-point precision loss (`0.1 + 0.2 = 0.30000000000000004`) financial ledger corrupt kore.
- **`ON DELETE RESTRICT` everywhere:** Kono customer ba product accidental delete korle order history bhenge jabe na; database immediately error throw kore atke debe.
- **`uq_order_items_order_product`:** Leading column `order_id` howay ei unique index ta `order_id` er FK index hisebe-o kaaj kore, tai alada `idx_order_items_order_id` laglo na — kintu `product_id` er jonno alada index create kora hoyeche.
- **`EXCLUDE USING gist`:** Duita concurrent request jodi same warehouse dock er overlapping time range book korte chay, kono application lock chharai PostgreSQL atomic bhabe second transaction reject korbe.

### 4.2 Production Join Patterns: Anti-Join, Lateral Top-N, and Reconciliation

Real backend engineering e shudhu simple `INNER JOIN` enough na. Nicher 3 ta query everyday production scenario solve kore.

```sql
-- queries.sql — Three high-value PostgreSQL 16 join patterns

-- 1. LEFT ANTI-JOIN: Find customers who registered > 30 days ago and have ZERO paid orders.
-- Notice the status filter is in ON (not WHERE) so unmatched customers remain NULL.
SELECT c.id, c.email, c.created_at
FROM customers c
LEFT JOIN orders o
  ON o.customer_id = c.id
  AND o.status = 'paid'
WHERE c.created_at < now() - INTERVAL '30 days'
  AND o.id IS NULL;

-- 2. LATERAL JOIN: Fetch the 3 most recent orders for each of the 50 newest customers.
-- Uses idx_orders_customer_created (customer_id, created_at DESC) for fast index seeks
-- instead of scanning and ranking the entire orders table with ROW_NUMBER().
SELECT c.public_id AS customer_id,
       c.full_name,
       recent.public_id AS order_id,
       recent.total_cents,
       recent.created_at AS ordered_at
FROM (
  SELECT id, public_id, full_name
  FROM customers
  ORDER BY created_at DESC
  LIMIT 50
) c
LEFT JOIN LATERAL (
  SELECT o.public_id, o.total_cents, o.created_at
  FROM orders o
  WHERE o.customer_id = c.id
  ORDER BY o.created_at DESC
  LIMIT 3
) recent ON true;

-- 3. FULL OUTER JOIN: Nightly financial reconciliation between internal paid orders
-- and external payment gateway settlements (finds missing or mismatched records on either side).
WITH internal_paid AS (
  SELECT public_id AS order_ref, total_cents
  FROM orders
  WHERE status = 'paid'
    AND created_at >= date_trunc('day', now() - INTERVAL '1 day')
    AND created_at <  date_trunc('day', now())
),
gateway_settled AS (
  SELECT order_ref, settled_cents
  FROM payment_settlements
  WHERE settled_date = current_date - 1
)
SELECT COALESCE(i.order_ref, g.order_ref) AS order_ref,
       i.total_cents AS internal_cents,
       g.settled_cents AS gateway_cents,
       CASE
         WHEN i.order_ref IS NULL THEN 'MISSING_INTERNAL'
         WHEN g.order_ref IS NULL THEN 'MISSING_GATEWAY'
         WHEN i.total_cents <> g.settled_cents THEN 'AMOUNT_MISMATCH'
       END AS discrepancy_type
FROM internal_paid i
FULL OUTER JOIN gateway_settled g
  ON g.order_ref = i.order_ref
WHERE i.order_ref IS NULL
   OR g.order_ref IS NULL
   OR i.total_cents <> g.settled_cents;
```

Ekhane protiti query er engineering reason clear:

- **Query 1** e `o.status = 'paid'` jodi `WHERE` clause e rakhten, tahole je customer er 0 ta order ache tar `o.status` holo `NULL`, ar `NULL = 'paid'` false howay query 0 row return korto — classic silent bug!
- **Query 2** e `LEFT JOIN LATERAL` protiti customer er jonno `idx_orders_customer_created` index theke top 3 row seek kore (50 customer * 3 rows = ~150 index lookups), pura 50M-row `orders` table sort korar dorkar pore na.
- **Query 3** e `FULL OUTER JOIN` ek shathe duita diker missing record ar amount discrepancy dhoray dey — payment system e nightly reconciliation er standard pattern.

### 4.3 RFC 9562 UUIDv7 Generator & Key Footprint Estimator (TypeScript)

Nicher zero-dependency Node.js 20+ TypeScript utility ta RFC 9562 compliant **UUIDv7** generate kore (monotonic sub-millisecond ordering shoho) ar ekta table er jonno `bigint` vs `UUIDv7` vs `UUIDv4` er estimated index footprint calculate kore.

```ts
// key-strategy.ts — RFC 9562 UUIDv7 generator + PostgreSQL index footprint estimator
// Run: npx tsx key-strategy.ts

import { randomBytes } from 'node:crypto';

const BIGINT_BYTES = 8;
const UUID_BYTES = 16;
const PG_TUPLE_INDEX_OVERHEAD_BYTES = 8; // IndexTupleData header + line pointer overhead
const FILL_FACTOR_SEQUENTIAL = 0.9; // B-tree rightmost append density (~90%)
const FILL_FACTOR_RANDOM = 0.65; // Random UUIDv4 steady-state B-tree density (~50%-70%)
const BYTES_PER_GB = 1024 ** 3;

let lastTimestampMs = 0;
let monotonicSeq = 0;

/**
 * Generates an RFC 9562 UUIDv7 string:
 * [48-bit Unix ms timestamp][4-bit version=7][12-bit rand_a / seq][2-bit variant=10][62-bit rand_b]
 */
export function generateUuidV7(): string {
  const bytes = randomBytes(UUID_BYTES);
  let nowMs = Date.now();

  if (nowMs <= lastTimestampMs) {
    monotonicSeq += 1;
    if (monotonicSeq > 0x0fff) {
      // Advance logical clock by 1ms if >4096 IDs are generated in the same millisecond
      lastTimestampMs += 1;
      monotonicSeq = 0;
    }
    nowMs = lastTimestampMs;
  } else {
    lastTimestampMs = nowMs;
    monotonicSeq = ((bytes[6] << 8) | bytes[7]) & 0x0fff;
  }

  // Write 48-bit big-endian Unix timestamp (bytes 0..5) using BigInt to avoid 32-bit bitwise truncation
  const ts = BigInt(nowMs);
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  // Set version 7 (0b0111) in high nibble of byte 6 + 12-bit monotonic sequence
  bytes[6] = 0x70 | ((monotonicSeq >> 8) & 0x0f);
  bytes[7] = monotonicSeq & 0xff;

  // Set RFC 9562 variant (0b10xx) in top two bits of byte 8
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

interface FootprintInput {
  rowCount: number;
  referencingFkIndexes: number; // Number of child FK B-tree indexes pointing to this PK
}

interface KeyFootprintEstimate {
  strategy: string;
  pkIndexGb: number;
  fkIndexesGb: number;
  totalKeyIndexesGb: number;
}

function estimateKeyIndexes(input: FootprintInput): KeyFootprintEstimate[] {
  if (input.rowCount <= 0) throw new Error('rowCount must be positive');
  if (input.referencingFkIndexes < 0) throw new Error('referencingFkIndexes cannot be negative');

  const specs = [
    { strategy: 'bigint (IDENTITY)', keyBytes: BIGINT_BYTES, fillFactor: FILL_FACTOR_SEQUENTIAL },
    { strategy: 'UUIDv7 (time-ordered)', keyBytes: UUID_BYTES, fillFactor: FILL_FACTOR_SEQUENTIAL },
    { strategy: 'UUIDv4 (random)', keyBytes: UUID_BYTES, fillFactor: FILL_FACTOR_RANDOM },
  ];

  return specs.map(({ strategy, keyBytes, fillFactor }) => {
    // PostgreSQL aligns index tuples to 8-byte boundaries (MAXALIGN)
    const alignedEntryBytes = Math.ceil((keyBytes + PG_TUPLE_INDEX_OVERHEAD_BYTES) / 8) * 8;
    const pkIndexBytes = (input.rowCount * alignedEntryBytes) / fillFactor;
    const fkIndexesBytes = pkIndexBytes * input.referencingFkIndexes;

    return {
      strategy,
      pkIndexGb: Number((pkIndexBytes / BYTES_PER_GB).toFixed(2)),
      fkIndexesGb: Number((fkIndexesBytes / BYTES_PER_GB).toFixed(2)),
      totalKeyIndexesGb: Number(((pkIndexBytes + fkIndexesBytes) / BYTES_PER_GB).toFixed(2)),
    };
  });
}

// Generate two consecutive UUIDv7s to verify lexical + chronological ordering
const firstId = generateUuidV7();
const secondId = generateUuidV7();
console.log({ firstId, secondId, lexicallyOrdered: firstId < secondId });

// Estimate for 100M rows with 3 child FK indexes (e.g., order_items, payments, shipments)
console.table(estimateKeyIndexes({ rowCount: 100_000_000, referencingFkIndexes: 3 }));
// bigint: ~1.66 GB PK, ~6.62 GB total
// UUIDv7: ~2.48 GB PK, ~9.93 GB total
// UUIDv4: ~3.44 GB PK, ~13.75 GB total (2.1x bigint + severe random write I/O)
```

Ei concrete estimation ta dekhay keno key choice matter kore: 100M row er ekta table ar tar 3 ta child FK index e `UUIDv4` ney ~13.75 GB, jekhane `bigint` ney ~6.62 GB — ar `UUIDv7` 9.93 GB e distributed generation + sequential B-tree append duitai dey. Note: PostgreSQL 18 e built-in `uuidv7()` function add hoyeche, ar PostgreSQL 16/17 e app-side generation ba `pg_uuidv7` extension standard practice.

## 5. System Designer's Trade-offs

Normalization level ar primary key strategy — dui khetrei kono "one-size-fits-all" rule nai. Nicher table ta key design options compare kore:

| Strategy | Read Performance | Write Performance | Consistency / Integrity | Storage Footprint | Best Fit |
|---|---|---|---|---|---|
| Strict 3NF / BCNF | Moderate (requires joins) | Fast (single-row updates) | Highest (zero anomalies) | Lowest (no duplication) | OLTP core entities (users, ledgers, inventory) |
| Controlled Denormalization (Snapshots / Rollups) | Fast (avoids heavy joins/counts) | Moderate (extra writes or triggers) | High if transactional; drift risk if async | Moderate | Order invoices, feed counters, dashboards |
| Heavy Denormalization (Flat Wide Tables) | Very fast single-row reads | Slow & error-prone fan-out updates | Low (update anomalies return) | High | Read-only OLAP warehouses, immutable logs |
| `bigint` Identity PK | Fastest (highest B-tree fanout) | Fastest (sequential append) | Single-DB sequence safe | Lowest (8 bytes) | Single-primary OLTP tables, high-join schemas |
| Dual-Key (`bigint` PK + `uuid` public ID) | Fast internal joins + safe API lookup | Fast (1 extra unique index) | Strong internal + non-enumerable API | Low-Moderate (8B FKs + 16B UK) | Production SaaS, fintech, e-commerce APIs |
| `UUIDv7` PK | Good (2x key size vs bigint) | Fast (time-ordered append) | Globally unique without coordination | Moderate (16 bytes everywhere) | Distributed / sharded / offline-first / multi-region |
| `UUIDv4` PK | Good point lookups, poor range scan | Poor at scale (random page splits, WAL) | Globally unique, zero timestamp leak | High (16B + low fill factor) | Small tables or strict non-temporal public tokens |

### When to use Strict Normalization (3NF / BCNF)

- Apni OLTP system of record build korchen (banking, e-commerce, SaaS billing, booking, inventory).
- Data frequently update hoy ar stale/contradictory copy ekdom unacceptable.
- Access patterns ekhono evolve hocche — normalized schema notun query ar notun feature ke cleanly support kore.

### When NOT to use Strict Normalization

- Read-heavy analytical / reporting warehouse (OLAP) jekhane billion-row aggregation chole — okhane star/snowflake schema ba columnar storage bhalo ([Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)).
- Immutable historical records (invoices, audit logs, shipment manifests) jekhane source table change holeo purono data change hote parbe na.
- Proven hot read path jekhane indexing er poreo multi-way join apnar p99 latency SLO breach korche.

### Pros

- **Zero update anomalies:** Ekta fact ek jaygay thake, tai consistency maintain kora simple.
- **Smaller write footprint:** Write amplification kom, transaction chhoto ar lock duration kom.
- **Database-enforced invariants:** Constraints ar foreign keys bug-prone app code theke data bachay.
- **Query flexibility:** Ad-hoc SQL ar future product requirements schema rewrite chharai serve kora jay.

### Cons

- **Join overhead on complex reads:** 5–8 ta table join korte gele query planner er kaaj bare, latency sensitive path e careful indexing lage.
- **Schema evolution discipline:** Column/table refactor korte zero-downtime migration pattern (expand/contract) follow korte hoy.
- **Horizontal sharding complexity:** Cross-shard foreign keys ar cross-shard joins distributed SQL chhara directly kaaj kore na ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).

### Alternatives

- **Document databases (MongoDB):** Aggregate-centric nested data (jemon product catalog with arbitrary per-category attributes, CMS pages) jekhane data always ekta aggregate hisebe read/write hoy ([Document Databases & MongoDB](/track-06-nosql-specialized-stores/03-document-databases-mongodb)).
- **PostgreSQL `JSONB` hybrid:** Core relational entities ke normalized column e rekhe, truly sparse/unstructured metadata ke `JSONB` column e rakha ([Schema Design Patterns & Zero-Downtime Migrations](/track-04-relational-databases/06-schema-design-and-migrations)).
- **CQRS + Materialized Read Projections:** Write side 3NF relational e rekhe, read side e denormalized table, Elasticsearch index, ba Redis cache maintain kora ([CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Unindexed foreign keys causing slow joins and delete lock storms.**
  *Symptom:* `DELETE FROM customers WHERE id = 42` korte 8 second lage, ar onno concurrent query hang hoye jay.
  *Root cause:* PostgreSQL foreign key column e automatic index banay na. Parent row delete korte gele Postgres child table (`orders`, 30M rows) e full sequential scan kore check kore kono child ache kina.
  *Fix:* Protiti foreign key column e explicit B-tree index create korun (unless leading column of an existing composite index already covers it).

- **32-bit `INT` / `SERIAL` primary key overflow.**
  *Symptom:* 2 bochor smoothly cholar por hothat peak traffic e `ERROR: nextval: reached maximum value of sequence` — puro app er write path 100% down.
  *Root cause:* `SERIAL` (32-bit `INT`) max ~2.14B; high-churn tables (events, webhooks, retries, soft-deleted rows) sequence gap shoho druto limit hit kore. `ALTER COLUMN TYPE BIGINT` 2B-row table e hours-long table rewrite lock ney.
  *Fix:* Day one thekei `BIGINT GENERATED ALWAYS AS IDENTITY` use korun. Sequence consumption monitor korun (`> 50%` hole alert).

- **Random `UUIDv4` as primary key on high-write tables.**
  *Symptom:* Table 50M row cross korar por insert latency 5x bere jay, disk IOPS spike kore, ar WAL generation 3x–4x jump kore.
  *Root cause:* Random 128-bit keys B-tree er scattered leaf page hit kore — index RAM er cheye boro hole protiti insert random disk read, frequent 50% page splits, ar WAL Full-Page Writes trigger kore.
  *Fix:* Internal PK er jonno `bigint` (with `public_id uuid` for APIs) athoba distributed ID lagle time-ordered **UUIDv7** use korun.

- **Blanket `ON DELETE CASCADE` on core business tables.**
  *Symptom:* Ekta support tool e ekta test organization delete koray 2.4 million child rows delete shuru holo — 45 second dhore row lock, replication lag 2 minute e uthe gelo, ar production checkout timeout khailo.
  *Root cause:* `ON DELETE CASCADE` ekta single massive transaction e cascading child row lock ar delete kore, WAL flood kore, ar audit history wipe kore.
  *Fix:* Core entity te `ON DELETE RESTRICT` use korun; bulk deletion lagle background job e small batches (jemon 1,000 rows per transaction) e delete korun ba soft-delete pattern apply korun.

- **Missing historical snapshots in strictly normalized order tables.**
  *Symptom:* Merchandising team product er price 10% baranor por finance report e last quarter er revenue 10% bere gelo — audit fail!
  *Root cause:* `order_items` e `unit_price_cents` na rekhe runtime e `products.price_cents` join kora hoyechilo.
  *Fix:* Checkout/event time er immutable business facts (price, tax rate, shipping address, currency) always snapshot column hisebe store korun.

- **Filtering a `LEFT JOIN` right-hand table inside `WHERE` instead of `ON`.**
  *Symptom:* "Customers with zero orders" dashboard 0 user dekhay, athoba "all products with this month's sales" query unsaleable product gulo ke hide kore dey.
  *Root cause:* `WHERE right_table.status = 'paid'` `NULL` row gulo drop kore dey, fole `LEFT JOIN` silently `INNER JOIN` e porinoto hoy.
  *Fix:* Right-hand table er match condition `ON` clause e rakhun, ar `WHERE` e shudhu left table filter ba `right_table.id IS NULL` anti-join check rakhun.

- **App-only validation without database constraints.**
  *Symptom:* Ek-i email e duita active user account, negative wallet balance (`-450` cents), ar double-booked appointment slots production e dekha jay.
  *Root cause:* Concurrent requests check-then-act race condition create kore, ar background workers / migration scripts API validator bypass kore.
  *Fix:* Every critical invariant (`UNIQUE`, `NOT NULL`, `CHECK`, `FOREIGN KEY`, `EXCLUDE`) database schema te enforce korun — app validation UX er jonno, DB constraint correctness er jonno.

### 1-Minute Cheat Sheet

- **Relational model** = tables (relations), rows (tuples), columns (attributes), domains (types + constraints) — default system of record for OLTP.
- **`NULL` means unknown** (three-valued logic): never write `= NULL` or `!= 'x'` without considering `NULL`; use `IS NULL` / `IS DISTINCT FROM`.
- **Surrogate keys** (`bigint` / `uuid`) mutable entity er jonno use korun; **natural keys** shudhu small, immutable lookup codes (`'BD'`, `'USD'`) e rakha bhalo.
- **PostgreSQL does NOT auto-index foreign keys** — always index FK columns manually to avoid sequential scans on joins and parent deletes.
- **Database constraints are the last line of defense:** combine `NOT NULL`, `UNIQUE` (`NULLS NOT DISTINCT`), `CHECK`, `FOREIGN KEY`, and `EXCLUDE` (for range overlaps).
- **1NF -> 2NF -> 3NF -> BCNF:** atomic values -> no partial dependency on composite PK -> no transitive dependency -> every determinant is a superkey.
- **Golden rule:** normalize to 3NF/BCNF first; denormalize selectively (snapshots, counters, materialized views) only for proven read bottlenecks or immutable historical facts.
- **Join safety:** put right-table conditions inside `ON` for `LEFT JOIN`, use `LEFT JOIN ... WHERE r.id IS NULL` for anti-joins, `LATERAL` for top-N per group, and `FULL OUTER JOIN` for reconciliation.
- **Never use 32-bit `INT`/`SERIAL`** for growing tables (~2.14B limit); start with `BIGINT GENERATED ALWAYS AS IDENTITY`.
- **Key choice:** use **Dual-Key (`bigint` PK + `uuid` public ID)** for single-primary OLTP, or **UUIDv7** for distributed/client-generated IDs — avoid random **UUIDv4** as PK on large write-heavy tables.
