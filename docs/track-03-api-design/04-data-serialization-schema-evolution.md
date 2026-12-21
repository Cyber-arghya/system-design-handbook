---
title: "Data Serialization & Schema Evolution"
description: "JSON vs Protobuf vs Avro vs MessagePack, binary wire encoding internals, schema compatibility rules, field tags, schema registries, and benchmarks."
---

# Data Serialization & Schema Evolution

> Service er memory te thaka object network wire ba disk e pathanor jonno compact byte e convert kora — ar production na bhenge shei data structure ke bochorer por bochor evolve kora — ei module e amra tar byte-level mechanics shikhbo.

**Prerequisites:** [REST API Design](/track-03-api-design/01-rest-api-design) · [gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e `OrderService` (Go te lekha) theke `BillingService` (TypeScript e lekha) te ekta `OrderCreated` event pathate hobe. `OrderService` er RAM e order ta ekta struct hisebe ache — pointer, memory padding, ar CPU endianness shoho. Apni shei raw memory dump direkt TCP socket e ba Kafka topic e pathate parben na, karon onno machine er language, architecture, ar memory layout alada.

Tai data ke wire ba disk e pathanor age ekta self-contained byte sequence e convert korte hoy — etake bole **serialization** (ba encoding / marshaling). Receiver pashe shei byte gulo theke abar in-memory object rebuild korake bole **deserialization** (ba decoding / unmarshaling).

Prothom dike shobai JSON use kore, ar 500 RPS porjonto kono somossa mone hoy na. Kintu system boro hole duita boro problem dhakka dey:

1. **CPU ar Bandwidth Tax:** Dhorun apnar payment pipeline 80,000 messages/second process kore. Protiti message e `"transaction_id"`, `"merchant_account_id"`, `"created_at_epoch_ms"` er moto field name bar bar UTF-8 text hisebe pathano hocche. Production profiling e dekha jay, service er **30% theke 45% CPU** shudhu JSON text parse kora, number ke ASCII theke float/int e convert kora, ar garbage collector clean kortei chole jacche. Cross-AZ network transfer bill o 3x–5x bere jay.
2. **Schema Evolution Nightmare:** Production e 50 ta microservice instance ek shathe shutdown kore notun version deploy kora hoy na. [Rolling deployment](/track-11-devops-cloud/06-deployment-strategies) cholar shomoy v1 ar v2 code 15 minute dhore ekshathe chole. Aro boro kotha — [Apache Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) topic e 14 din age likha v1 event aajker v2 consumer read kore, ba [Redis](/track-07-caching/04-redis-deep-dive) cache e purono format e rakha session notun code deserialize korte giye crash kore.

Ekta real-world analogy bhabun. **JSON** holo protiti parcel er gaye puro address, sender name, ar item list hate likhe pathano — manush shohoje porte pare, kintu 1 lakh parcel pathale paper ar ink er khoroch akash-choya. Onnodike **Protobuf** ba **Avro** holo standardized cargo container — container er gaye shudhu ekta choto manifest code (`Schema ID: 42`) ar compact slot number thake. Port er crane (deserializer) manifest registry dekhe milliseconds e bujhe ney kon slot e ki ache.

Real systems e ei choice architecture er backbone: Google ar Uber internal RPC te Protobuf use kore, LinkedIn ar Airbnb Kafka event stream e Avro + Schema Registry chalay, ar public web API te JSON standard hisebe thake.

## 2. Architecture & Visual Diagram

Modern distributed system e serialization shudhu ekta library call na — eta ekta end-to-end **schema-governed pipeline**, jekhane CI/CD build time theke shuru kore runtime wire framing porjonto compatibility enforce kora hoy.

```mermaid
flowchart LR
  DEV["Engineer (PR with Schema v2)"] --> CI["CI Gate (Compatibility Check)"]
  CI --> REG[("Schema Registry")]

  PROD["Producer Service (v2)"] -. "1. Register / Lookup ID (cached)" .-> REG
  PROD --> SER["Binary Serializer"]
  SER --> WIRE["Wire Frame: Magic 0x00 + 4B Schema ID + Binary Payload"]
  WIRE --> BROKER["Transport (Kafka / gRPC / Redis)"]

  BROKER --> DESER1["Consumer v1 (Old Reader)"]
  BROKER --> DESER2["Consumer v2 (New Reader)"]

  DESER1 -. "2. Fetch Writer Schema by ID (cached)" .-> REG
  DESER2 -. "2. Fetch Writer Schema by ID (cached)" .-> REG

  DESER1 --> APP1["App v1 (Ignores New Field)"]
  DESER2 --> APP2["App v2 (Uses Default if Old Msg)"]
```

**Diagram walkthrough:**

- **CI Gate (Shift-Left Check):** Developer schema v2 (`.proto` ba `.avsc`) change kore PR open korlei CI pipeline Schema Registry ba `buf breaking` er sathe check kore. Breaking change thakle merge block hoye jay.
- **Schema Registry:** Protiti immutable schema version ke ekta unique 32-bit integer **Schema ID** assign kore. Schema purota protiti message er sathe na pathiye shudhu ei 4-byte ID pathano hoy.
- **Producer & Wire Frame:** Producer prothombar schema register kore ID local memory te cache kore ney. Tarpor protiti message e ekta tiny header (`0x00` magic byte + 4-byte Schema ID) ar compact binary payload jure diye transport e pathay.
- **Transport Layer:** Kafka, gRPC, ba Redis shudhu opaque byte array dekhe — tara payload er bhitore ki ache seta jane na, fole zero-copy forwarding possible hoy.
- **Heterogeneous Consumers (v1 & v2):** Rolling deploy ba historical replay er shomoy Consumer v1 (old code) ar Consumer v2 (new code) duijon-i message read kore. Tader local cache e Writer Schema ID na thakle ekbar Registry theke fetch kore ney. Compatibility rule thik thakle v1 unknown field skip kore ar v2 missing field e default value boshiye safely kaaj chalay.

## 3. Deep Dive & Working Mechanism

### 3.1 JSON vs MessagePack vs Protobuf vs Apache Avro

Char-ta format er core philosophy ekdom alada. Ei difference ta bujhlei 90% serialization decision clear hoye jabe:

1. **JSON (RFC 8259) — Text-based, Schema-less, Self-describing:**
   Protiti record er shathe field name gulo UTF-8 string hisebe repeat hoy. Browser, `curl`, log viewer shobai directly porte pare. Kintu JSON er tin-ta structural limit ache:
   - **Number precision trap:** JSON e integer ar floating-point er moddhe kono alada type nai. JavaScript (IEEE 754 double) shudhu `2^53 - 1` (`9,007,199,254,740,991`) porjonto exact integer rakhte pare — 64-bit Snowflake ID ([Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation)) number hisebe pathale silently corrupt hoye jay.
   - **No native binary type:** Raw byte array (hash, image thumbnail, encryption IV) pathate hole Base64 encode korte hoy, ja payload size **33% bariye dey**.
   - **No built-in schema enforcement:** Field type change holeo JSON parser kichu bolbe na, runtime e business logic crash korbe.

2. **MessagePack — Binary, Schema-less, Self-describing:**
   MessagePack ke bola hoy *"It's like JSON, but fast and small."* JSON er data model (map, array, int, float, string, bool, null) ke text er bodole compact binary type-tag diye encode kore. Extra subidha holo native `bin` (raw bytes) ar `ext` (timestamp er moto custom type) support ache. Kintu default map mode e **field name gulo ekhono protiti message e repeat hoy** — tai schema-first format er moto extreme compaction pawa jay na.

3. **Protocol Buffers (Protobuf) — Binary, Schema-first, Tag-based:**
   Data structure age `.proto` IDL file e define korte hoy, ar `protoc` ba `buf` diye Go, TypeScript, Java, Rust er strict typed code generate kora hoy. Wire e **kono field name jay na** — tar bodole protiti field er jonno ekta choto numeric **field tag** (1, 2, 3...) ar **wire type** pathano hoy. Ei tag-based design er karone schema na jeneo unknown field safely skip kora jay, ja RPC ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)) er jonno ideal.

4. **Apache Avro — Binary, Schema-first, Positional (Tag-less):**
   Avro aro ek dhap egiye jay: wire e **kono field name o jay na, kono field tag o jay na!** Shudhu raw binary value gulo schema te je order e lekha ache, thik shei order e pashapashi boshiye dewa hoy. Tai Avro data decode korte gele receiver er kache obosshoi duita jinish lagbe:
   - **Writer's Schema:** Producer kon schema version diye byte gulo likheche.
   - **Reader's Schema:** Consumer kon schema version expect korche.
   Avro runtime ei duita schema ke field **name** diye match kore (schema resolution). Eta high-volume Kafka topic ar Hadoop/Iceberg/S3 data lake er jonno unbeatable, karon protiti record e tag overhead 0 bytes.

### 3.2 Binary Encoding Internals (Byte-by-Byte Anatomy)

Theory bad diye ekta concrete record dhore dekhi char-ta format wire e exactly ki byte produce kore. Dhorun amader payload:

```json
{"userId":150,"amountCents":4999,"currency":"BDT","isVerified":true}
```

#### 1. JSON Wire Footprint: 68 Bytes

Minified JSON (whitespace chhara) thik 68 bytes UTF-8 text. Ekhane actual data (`150`, `4999`, `BDT`, `true`) matro 14 character, ar baki **54 bytes (79%)** purotai syntax overhead — quotes, colons, braces, ar repeated field names.

#### 2. MessagePack Wire Footprint: 50 Bytes

MessagePack prothom byte e type ar length ekshathe pack kore (`fixmap`, `fixstr`, `uint8`, `uint16`):

```text
84                                     # fixmap: 4 key-value pairs (1000_0100)
a6 75 73 65 72 49 64                   # fixstr(6): "userId"
cc 96                                  # uint8: 150 (0x96)
ab 61 6d 6f 75 6e 74 43 65 6e 74 73    # fixstr(11): "amountCents"
cd 13 87                               # uint16 big-endian: 4999 (0x1387)
a8 63 75 72 72 65 6e 63 79             # fixstr(8): "currency"
a3 42 44 54                            # fixstr(3): "BDT"
aa 69 73 56 65 72 69 66 69 65 64       # fixstr(10): "isVerified"
c3                                     # boolean: true
```

JSON theke 26% choto ar parse korte 2x–3x fast (ASCII string theke integer parse kora lage na), kintu kheyal korun: **39 bytes (78%) ekhono shudhu field name er string ar tar length header!**

#### 3. Protobuf Wire Format: 13 Bytes

Protobuf **TLV (Tag-Length-Value)** ba **Tag-Value** structure follow kore. Protiti field shuru hoy ekta varint **key** diye:

```text
key = (field_number << 3) | wire_type
```

Lower 3 bits bole dey value tar length koto byte (wire type), jate decoder unknown field pele thik kotogulo byte skip korte hobe ta jante pare:

| Wire Type | Name | Used For | How Length Is Known |
|---|---|---|---|
| `0` | `VARINT` | `int32`, `int64`, `uint32`, `uint64`, `sint32`, `sint64`, `bool`, `enum` | Read until MSB (`bit 7`) is `0` |
| `1` | `I64` | `fixed64`, `sfixed64`, `double` | Always exactly 8 bytes |
| `2` | `LEN` | `string`, `bytes`, nested messages, packed repeated fields | Varint byte length prefix, then N bytes |
| `5` | `I32` | `fixed32`, `sfixed32`, `float` | Always exactly 4 bytes |

**Base-128 Varint kivabe kaaj kore?**
Choto number (jemon `150`) ke 8-byte `int64` e pathano opochoy. Varint protiti byte er **Most Significant Bit (MSB, bit 7)** ke continuation flag hisebe use kore (`1` mane aro byte ache, `0` mane shesh byte), ar baki 7 bit e number ta **little-endian** order e rakhe:

1. `150` in binary = `10010110` (8 bits, 7 bit e atbe na).
2. 7-bit chunk e bhag korun (LSB first): low 7 bits `0010110`, high bits `0000001`.
3. Continuation bit lagan: prothom byte `1_0010110` (`0x96`), ditiyo byte `0_0000001` (`0x01`).
4. Wire output: `96 01` — shudhu **2 bytes**!

**ZigZag Encoding keno lagbe (`int32` vs `sint32`)?**
Negative number (jemon `-1`) two's complement e `0xFFFFFFFFFFFFFFFF` (64 ta `1` bit). Normal `int32`/`int64` varint e `-1` encode korte **puro 10 bytes** lage! Ei problem solve korte Protobuf ar Avro **ZigZag encoding** use kore, ja signed integer ke unsigned e map kore:

```text
ZigZag(n) for 32-bit = (n << 1) ^ (n >> 31)
0 -> 0,  -1 -> 1,  1 -> 2,  -2 -> 3,  2 -> 4,  -100 -> 199
```

Ekhon `-1` encode hoy `0x01` — matro **1 byte**!

Ebar amader record ta Protobuf schema (`1: user_id`, `2: amount_cents`, `3: currency`, `4: is_verified`) diye encode korle wire bytes:

```text
08 96 01             # field 1, wire 0 ((1<<3)|0 = 0x08), varint 150 (96 01)
10 87 27             # field 2, wire 0 ((2<<3)|0 = 0x10), varint 4999 (87 27)
1a 03 42 44 54       # field 3, wire 2 ((3<<3)|2 = 0x1a), len 3, "BDT"
20 01                # field 4, wire 0 ((4<<3)|0 = 0x20), varint 1 (true)
```

Total = **13 bytes** — JSON er cheye **5.2x choto**!

#### 4. Apache Avro Wire Format: 9 Bytes (Payload Only)

Avro te shob integer/long default e ZigZag varint, ar kono field tag nai:

```text
ac 02                # userId: ZigZag(150) = 300 -> varint [0xac, 0x02]
8e 4e                # amountCents: ZigZag(4999) = 9998 -> varint [0x8e, 0x4e]
06 42 44 54          # currency: ZigZag(len 3) = 6 (0x06), "BDT"
01                   # isVerified: 1 byte boolean (true)
```

Total payload = **9 bytes**! Kafka te Confluent 5-byte wire frame (`0x00` + 4-byte Schema ID) jog korle single message 14 bytes, ar ekta 10,000-row Avro Object Container File e schema header ekbar likha hoy bole per-record average 9 bytes-i thake.

### 3.3 Schema Evolution & Compatibility Modes

Distributed system e code ar data ek shathe migrate hoy na. Tai schema change korar shomoy apnake proshno korte hobe: *"Purono code ki notun data porte parbe? Notun code ki purono data porte parbe?"*

```mermaid
sequenceDiagram
  participant P1 as Producer v1 (Old)
  participant P2 as Producer v2 (New)
  participant K as Kafka Topic (Retains 7 Days)
  participant C1 as Consumer v1 (Old)
  participant C2 as Consumer v2 (New)

  P1->>K: Event A (Schema v1: userId, amount)
  P2->>K: Event B (Schema v2: userId, amount, taxCents=0)
  K->>C2: Reads Event A (Backward Compatibility)
  Note over C2: Missing taxCents filled with default 0
  K->>C1: Reads Event B (Forward Compatibility)
  Note over C1: Unknown field taxCents safely ignored
```

Compatibility er char-ta standard mode ache:

| Mode | Definition | Safe Changes | Mandatory Rollout Order | Typical Use Case |
|---|---|---|---|---|
| **BACKWARD** | New Reader (v2) reads Old Writer (v1) data | Delete field; add optional field **with default** | Upgrade **Consumers first**, then Producers | Kafka replay, S3/data lake reads, DB snapshots |
| **FORWARD** | Old Reader (v1) reads New Writer (v2) data | Add field; delete optional field (that had default) | Upgrade **Producers first**, then Consumers | Mobile/IoT clients that cannot force-update |
| **FULL** | Both Backward AND Forward | Only add optional field with default; only delete optional field with default | **Any order** (safe for rolling & canary deploys) | Microservice RPCs, multi-team Kafka event buses |
| **NONE** | No compatibility check | Anything | Stop-the-world coordinated downtime | Ephemeral dev topics only (avoid in prod) |

#### Transitive vs Non-Transitive Compatibility

Default `BACKWARD` ba `FULL` check shudhu `v(N)` ke `v(N-1)` er sathe compare kore. Eta ekta subtle bug create korte pare:

1. `v1`: field `coupon_code` (`string`, default `""`) ache.
2. `v2`: `coupon_code` remove kora holo (`FULL` compatible with `v1`).
3. `v3`: `coupon_code` abar add kora holo, kintu ei bar type `int32` (`FULL` compatible with `v2`, karon `v2` te field tai chilo na!).
4. Ekhon `v3` consumer jokhon Kafka theke 5 din purono `v1` event read korbe, tokhon `string` ke `int32` hisebe parse korte giye **crash korbe!**

Solution: Event streaming ar persistent storage e shobshomoy **`BACKWARD_TRANSITIVE`** ba **`FULL_TRANSITIVE`** mode enable korun. Eta `v(N)` ke `v1, v2, ..., v(N-1)` **shob** purono version er sathe validate kore.

### 3.4 Field Numbering, Tag Reuse & Evolution Rules

Protobuf use korle field number (tag) holo apnar wire contract er primary key. Field name change korle wire bhangbe na, kintu tag bhul korle production data silently corrupt hoye jabe.

1. **Tag Range Cost Optimization:**
   - Tags `1` to `15` encode in **1 byte** (tag key fits in 7 bits: 4 bits for field number + 3 bits for wire type). Shobcheye beshi populated field gulo `1–15` e rakhun.
   - Tags `16` to `2047` take **2 bytes**. Rare ba optional metadata field egulote din.
   - Tags `19000` to `19999` Protobuf implementation er jonno reserved — compiler egulo reject korbe. Max tag number `536,870,911` (`2^29 - 1`).

2. **Never Reuse a Deleted Tag (Use `reserved`):**
   Field `4` (`legacy_discount`) delete korar por jodi 6 mash pore onno developer field `4` e `shipping_fee` boshiye dey, tahole purono cache ba Kafka message er `legacy_discount` silently `shipping_fee` hoye decode hobe! Tai field delete korle obosshoi number ar name duitai reserve korte hoy:
   - `reserved 4, 9 to 11;` (protects binary wire format)
   - `reserved "legacy_discount", "old_tier";` (protects Protobuf-to-JSON mapping)

3. **Type Evolution Traps (Wire-Compatible vs Silently Corrupting):**
   - **Safe (with range caveat):** `int32` ↔ `int64` ↔ `uint32` ↔ `uint64` (same wire type `0`, standard varint; kintu `int64` theke `int32` korle boro value truncate hobe). `string` ↔ `bytes` (same wire type `2`, jodi valid UTF-8 hoy).
   - **Silently Corrupting (NEVER do this):** `int32` → `sint32` ba `int64` → `sint64`. Duiter-i wire type `0`, tai decoder kono error throw korbe na! Kintu `int32` er value `150` ke `sint32` ZigZag decoder `75` hisebe decode korbe, ar `1` ke `-1` banabe!
   - **Wire-Breaking:** `int32` (wire type `0`) → `fixed32` (wire type `5`) ba `string` (wire type `2`) → `int32` (wire type `0`). Decoder wire type mismatch dekhe field drop korbe ba error debe.

4. **Field Presence & Explicit `optional` in Proto3:**
   Proto3 te scalar field (`int64`, `bool`, `string`) jodi default value (`0`, `false`, `""`) hoy, tahole encoder sheta wire e pathay-i na. Result: receiver bujhte pare na client ki explicitly `discount = 0` pathiyeche naki field tai omit koreche. Partial update (`PATCH` / `UpdateOrder`) e eta dangerous. Modern Proto3 (v3.15+) ar Protobuf Editions e explicit `optional int32 discount_bps = 5;` use korun, jate generated code e `hasDiscountBps()` / pointer presence check thake.

5. **Avro Renaming & Union Rules:**
   Avro tag use kore na, field **name** diye writer ar reader schema match kore. Tai Avro te field rename korle `aliases: ["old_field_name"]` dite hoy. Ar Avro te nullable field mane union type `["null", "string"]` — kheyal rakhben, union er default value obosshoi **prothom branch** er type er shathe match korte hobe (`"default": null` hole `"null"` prothom e thakte hobe).

### 3.5 Schema Registries & Production Governance

Avro use korle **Schema Registry** mandatory (karon writer schema chhara Avro byte decode kora oshombhob). Protobuf ar JSON Schema teo multi-team event architecture e Schema Registry (Confluent Schema Registry, AWS Glue Schema Registry, Redpanda Schema Registry, Apicurio) huge safety dey.

**Runtime Caching Mechanism (Zero Hot-Path Bottleneck):**
Oneke bhoy pay: *"Protiti Kafka message e ki Schema Registry ke HTTP call korte hobe?"* Ekdom na.
1. Schema IDs are **strictly immutable** — ID `42` chirokal-i thik shei exact schema-i thakbe.
2. Producer startup e ba prothom message e schema register/lookup kore `schemaHash -> schemaId` local in-memory map e cache kore.
3. Consumer message er prothom 5 byte pore (`0x00` + 4-byte ID `42`). Local cache e `42` thakle 0 network call e decode kore. Na thakle ekbar HTTP `GET /schemas/ids/42` kore forever cache kore rakhe.
4. Registry 10 minute down thakleo existing producer ar consumer er traffic **100% uninterrupted** thake — shudhu notun schema version register kora ta temporary pause hoy.

**Subject Naming Strategies (Kafka):**
- **`TopicNameStrategy` (default):** Subject naam hoy `orders-value`. Ekta topic e ekta event type thakle eta best.
- **`RecordNameStrategy`:** Subject naam hoy `com.shop.OrderCreated`. Jokhon ekta single topic e multiple related event (`OrderCreated`, `OrderCancelled`, `OrderShipped`) strict ordering rakhar jonno pathate hoy ([Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture)), tokhon eta use kora hoy.
- **`TopicRecordNameStrategy`:** `orders-com.shop.OrderCreated` — topic-scoped multi-event evolution er jonno.

Contract governance ar API lifecycle er boro picture dekhte hole [API Contracts, Versioning & Evolution](/track-03-api-design/07-api-contracts-versioning) module ta dekhun.

### 3.6 Size, CPU & Latency Benchmarks

Theory r pashe concrete number thaka dorkar. Nicher benchmark ta ekta realistic 12-field e-commerce `OrderEvent` struct (~340 bytes JSON per record) er upor Go 1.22 (4-vCPU Linux server, `encoding/json` vs `vmihailenco/msgpack` vs `google.golang.org/protobuf` vs `hamba/avro`) er typical production measurement dekhay:

| Metric (12-field OrderEvent) | JSON (std) | JSON + Zstd (batch 100) | MessagePack | Protobuf v3 | Avro (hamba) |
|---|---|---|---|---|---|
| Single record wire size | 342 B | — | 238 B | 86 B | 74 B (+5 B frame) |
| 100-record batch size | 34.2 KB | 5.4 KB | 23.8 KB | 8.6 KB (3.9 KB zstd) | 7.4 KB (3.4 KB zstd) |
| Serialize latency (single) | 1.95 µs | ~14 µs (per batch amortized) | 0.85 µs | 0.32 µs | 0.28 µs |
| Deserialize latency (single) | 4.80 µs | ~18 µs (per batch amortized) | 1.60 µs | 0.48 µs | 0.41 µs |
| Allocations per decode | 18 allocs | 22 allocs | 9 allocs | 3 allocs | 2 allocs |
| Relative CPU at 100k msg/s | 1.00x (baseline) | 0.85x (compression CPU) | 0.36x | 0.12x | 0.10x |

**Tin-ta critical benchmark takeaway:**

1. **Decode is 2x–3x slower than encode in JSON:** Reflection, UTF-8 validation, string key matching, ar dynamic heap allocation er karone JSON deserialization p99 latency ar GC pause spike koray ([Latency & Percentiles](/track-01-foundations/03-performance-latency-throughput)).
2. **Compression closes the wire-size gap on batches, NOT the CPU gap:** 100-record batch e Zstd/Gzip dile JSON 34 KB theke 5.4 KB hoye jay, kintu JSON + Zstd decode korte CPU khoroch Protobuf er cheye **6x–8x beshi**!
3. **Small single RPC messages (< 500 B):** Unary gRPC ba Redis cache GET e compression ulto size bariye dite pare (header overhead) ar latency add kore. Ekhane binary format (Protobuf / Avro / MessagePack) both network ar CPU te clear winner.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Safe Protobuf Evolution & Buf Breaking-Change Gate

Nicher `.proto` file ta dekhay ekta production payment event kivabe v1 theke v2 te safely evolve korte hoy — `reserved` tag/name, `sint64` for signed delta, ar explicit `optional` field presence shoho. Pashe `buf.yaml` config ta CI pipeline e automatically kono breaking change (tag reuse, type change, field deletion without rule) block kore dey.

```protobuf
// proto/payments/v1/payment_event.proto
syntax = "proto3";

package payments.v1;

option go_package = "github.com/acme/payments/gen/payments/v1;paymentsv1";

// PaymentSettledEvent represents an immutable ledger settlement event.
// Compatibility policy: FULL_TRANSITIVE (Kafka retention = 30 days).
message PaymentSettledEvent {
  // Tags 1-15 use 1-byte keys; assign them to high-frequency core fields.
  string event_id = 1;
  string merchant_id = 2;

  // Store money in minor units (paisa/cents) as int64 — never float/double.
  int64 gross_amount_minor = 3;

  // Retired in v2: replaced by structured fee_breakdown (tag 16).
  // Reserve BOTH the field number (wire safety) and name (JSON safety).
  reserved 4;
  reserved "legacy_flat_fee";

  string currency_code = 5; // ISO 4217 e.g. "BDT", "USD"

  // Use sint64 when negative values are common (refunds/adjustments):
  // ZigZag encodes -100 in 2 bytes instead of 10 bytes with int64.
  sint64 net_adjustment_minor = 6;

  // Explicit presence in proto3 distinguishes "0% discount" from "not provided".
  optional int32 promo_discount_bps = 7;

  // Enum zero value MUST be UNSPECIFIED so older readers handle unknown values safely.
  SettlementRail rail = 8;

  // Tags 16+ use 2-byte keys; suitable for optional or newly added v2 metadata.
  FeeBreakdown fee_breakdown = 16;
  int64 settled_at_unix_ms = 17;
}

enum SettlementRail {
  SETTLEMENT_RAIL_UNSPECIFIED = 0;
  SETTLEMENT_RAIL_CARD = 1;
  SETTLEMENT_RAIL_MFS = 2;
  SETTLEMENT_RAIL_BANK_EFT = 3;
}

message FeeBreakdown {
  int64 gateway_fee_minor = 1;
  int64 platform_fee_minor = 2;
  int64 vat_minor = 3;
}
```

```yaml
# buf.yaml — enforced in GitHub Actions on every PR via `buf breaking --against '.git#branch=main'`
version: v2
modules:
  - path: proto
lint:
  use:
    - STANDARD
  except:
    - PACKAGE_VERSION_SUFFIX
breaking:
  use:
    # WIRE_JSON protects both binary Protobuf consumers AND ProtoJSON gateways.
    - WIRE_JSON
```

**Banglish explanation:** Ekhane kheyal korun, field `4` (`legacy_flat_fee`) remove korar shomoy amra shudhu line ta delete kore dei nai — `reserved 4;` ar `reserved "legacy_flat_fee";` add korechi. Tar shathe `buf.yaml` e `WIRE_JSON` breaking rule set kora ache, jate kono engineer bhul kore tag `3` er type `int64` theke `sint64` e change korle ba reserved tag reuse korle CI merge-i korte na dey.

### 4.2 Production TypeScript Confluent Wire-Frame Codec with Local Schema Cache

Kafka ba event bus e Confluent-compatible wire format (`[0x00 | 4-byte Big-Endian Schema ID | Binary Payload]`) kivabe production TypeScript e safely implement korben — timeout, immutable LRU/Map caching, ar strict bounds validation shoho — ta niche dewa holo:

```ts
// wire-codec.ts — Confluent-compatible wire framing with cached Schema Registry lookups.
// Node.js 20+ (uses native fetch and AbortSignal.timeout).

const WIRE_MAGIC_BYTE = 0x00;
const WIRE_HEADER_BYTES = 5; // 1 byte magic + 4 bytes uint32 big-endian schema ID
const REGISTRY_TIMEOUT_MS = 2_000;
const MAX_CACHED_SCHEMAS = 512;

export interface SchemaRegistryConfig {
  readonly baseUrl: string;
  readonly authHeader?: string;
}

export interface DecodedEnvelope<T> {
  readonly schemaId: number;
  readonly payload: T;
}

type BinaryDecoder<T> = (writerSchemaJson: string, payloadBytes: Uint8Array) => T;

export class CachedWireCodec {
  // Schema IDs are immutable, so caching eliminates Registry HTTP calls on the hot path.
  private readonly schemaById = new Map<number, string>();
  private readonly inflightById = new Map<number, Promise<string>>();

  constructor(private readonly config: SchemaRegistryConfig) {}

  /**
   * Frames a pre-serialized Avro/Protobuf binary payload with the 5-byte Confluent header.
   */
  public encodeFrame(schemaId: number, payload: Uint8Array): Uint8Array {
    if (!Number.isInteger(schemaId) || schemaId <= 0 || schemaId > 0xffffffff) {
      throw new RangeError(`Invalid schemaId: ${schemaId} (must fit in uint32 > 0)`);
    }

    const frame = new Uint8Array(WIRE_HEADER_BYTES + payload.byteLength);
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    view.setUint8(0, WIRE_MAGIC_BYTE);
    view.setUint32(1, schemaId, false); // big-endian network byte order
    frame.set(payload, WIRE_HEADER_BYTES);
    return frame;
  }

  /**
   * Parses the 5-byte header, resolves the immutable writer schema from cache/registry,
   * and invokes the format-specific decoder (Avro or Protobuf).
   */
  public async decodeFrame<T>(
    frame: Uint8Array,
    decodePayload: BinaryDecoder<T>,
  ): Promise<DecodedEnvelope<T>> {
    if (frame.byteLength < WIRE_HEADER_BYTES) {
      throw new Error(`Corrupt wire frame: expected >= ${WIRE_HEADER_BYTES} bytes, got ${frame.byteLength}`);
    }

    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const magic = view.getUint8(0);
    if (magic !== WIRE_MAGIC_BYTE) {
      throw new Error(`Unsupported wire magic byte: 0x${magic.toString(16)} (expected 0x00)`);
    }

    const schemaId = view.getUint32(1, false);
    const writerSchema = await this.getWriterSchema(schemaId);
    const payloadSlice = frame.subarray(WIRE_HEADER_BYTES); // zero-copy view

    return {
      schemaId,
      payload: decodePayload(writerSchema, payloadSlice),
    };
  }

  private async getWriterSchema(schemaId: number): Promise<string> {
    const cached = this.schemaById.get(schemaId);
    if (cached !== undefined) {
      return cached;
    }

    // Deduplicate concurrent fetches when a new schema ID first appears at high throughput.
    const existingFetch = this.inflightById.get(schemaId);
    if (existingFetch !== undefined) {
      return existingFetch;
    }

    const fetchPromise = this.fetchSchemaFromRegistry(schemaId)
      .then((schema) => {
        if (this.schemaById.size >= MAX_CACHED_SCHEMAS) {
          const oldestKey = this.schemaById.keys().next().value;
          if (oldestKey !== undefined) {
            this.schemaById.delete(oldestKey);
          }
        }
        this.schemaById.set(schemaId, schema);
        return schema;
      })
      .finally(() => {
        this.inflightById.delete(schemaId);
      });

    this.inflightById.set(schemaId, fetchPromise);
    return fetchPromise;
  }

  private async fetchSchemaFromRegistry(schemaId: number): Promise<string> {
    const url = `${this.config.baseUrl.replace(/\/$/, '')}/schemas/ids/${schemaId}`;
    const headers: Record<string, string> = { Accept: 'application/vnd.schemaregistry.v1+json' };
    if (this.config.authHeader) {
      headers.Authorization = this.config.authHeader;
    }

    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Schema Registry lookup failed for ID ${schemaId}: HTTP ${response.status}`);
    }

    const body = (await response.json()) as { schema?: string };
    if (typeof body.schema !== 'string' || body.schema.length === 0) {
      throw new Error(`Schema Registry returned malformed payload for ID ${schemaId}`);
    }
    return body.schema;
  }
}
```

**Banglish explanation:** Ei implementation e tin-ta production detail ache ja tutorial code e thake na: (1) `inflightById` map diye request coalescing kora hoyeche — jate notun Schema ID `43` prothombar 10,000 msg/s e ashle Registry te 10,000 ta parallel HTTP call na giye **shudhu 1 ta call** jay; (2) `frame.subarray(WIRE_HEADER_BYTES)` zero-copy slice return kore, extra buffer allocation hoy na; ar (3) `AbortSignal.timeout(2_000)` ensure kore Registry slow hole consumer forever hang korbe na.

### 4.3 Go Base-128 Varint, ZigZag & Forward-Compatible Unknown-Tag Skipping

Protobuf er bhitore exact byte encoding ar unknown-field skipping kivabe kaaj kore ta nijer chokhe dekhar jonno Go 1.22+ e ekta clean, production-grade wire decoder sketch:

```go
// wire_codec.go — demonstrates Protobuf-style varint, ZigZag, and safe unknown-tag skipping.
package serialization

import (
	"encoding/binary"
	"errors"
	"fmt"
)

const (
	wireTypeVarint uint64 = 0
	wireTypeFixed64 uint64 = 1
	wireTypeBytes  uint64 = 2
	wireTypeFixed32 uint64 = 5

	fieldUserID      uint64 = 1
	fieldAmountDelta uint64 = 2
	fieldCurrency    uint64 = 3
)

var (
	ErrTruncatedWire = errors.New("truncated binary wire payload")
	ErrUnknownWire   = errors.New("unsupported wire type")
)

type LedgerEventV1 struct {
	UserID      uint64
	AmountDelta int64  // ZigZag-encoded signed delta (e.g., -250 cents)
	Currency    string
}

// EncodeZigZag64 maps signed integers so small negatives use 1-2 bytes in varint.
func EncodeZigZag64(v int64) uint64 {
	return uint64((v << 1) ^ (v >> 63))
}

// DecodeZigZag64 reverses ZigZag encoding back into a signed int64.
func DecodeZigZag64(u uint64) int64 {
	return int64((u >> 1) ^ -(u & 1))
}

// DecodeLedgerV1 parses a binary payload and safely skips unknown fields added in v2+.
func DecodeLedgerV1(buf []byte) (LedgerEventV1, error) {
	var evt LedgerEventV1
	offset := 0

	for offset < len(buf) {
		key, n := binary.Uvarint(buf[offset:])
		if n <= 0 {
			return evt, ErrTruncatedWire
		}
		offset += n

		fieldNum := key >> 3
		wireType := key & 0x07

		switch fieldNum {
		case fieldUserID:
			if wireType != wireTypeVarint {
				return evt, fmt.Errorf("field %d: unexpected wire type %d", fieldNum, wireType)
			}
			val, m := binary.Uvarint(buf[offset:])
			if m <= 0 {
				return evt, ErrTruncatedWire
			}
			evt.UserID = val
			offset += m

		case fieldAmountDelta:
			if wireType != wireTypeVarint {
				return evt, fmt.Errorf("field %d: unexpected wire type %d", fieldNum, wireType)
			}
			raw, m := binary.Uvarint(buf[offset:])
			if m <= 0 {
				return evt, ErrTruncatedWire
			}
			evt.AmountDelta = DecodeZigZag64(raw)
			offset += m

		case fieldCurrency:
			if wireType != wireTypeBytes {
				return evt, fmt.Errorf("field %d: unexpected wire type %d", fieldNum, wireType)
			}
			strLen, m := binary.Uvarint(buf[offset:])
			if m <= 0 {
				return evt, ErrTruncatedWire
			}
			offset += m
			if strLen > uint64(len(buf)-offset) {
				return evt, ErrTruncatedWire
			}
			evt.Currency = string(buf[offset : offset+int(strLen)])
			offset += int(strLen)

		default:
			// Forward compatibility: unknown tags from v2/v3 producers are skipped cleanly
			// using only the 3-bit wireType without needing the v2 schema.
			skipped, err := skipUnknownField(buf[offset:], wireType)
			if err != nil {
				return evt, err
			}
			offset += skipped
		}
	}
	return evt, nil
}

func skipUnknownField(rem []byte, wireType uint64) (int, error) {
	switch wireType {
	case wireTypeVarint:
		_, n := binary.Uvarint(rem)
		if n <= 0 {
			return 0, ErrTruncatedWire
		}
		return n, nil
	case wireTypeFixed64:
		if len(rem) < 8 {
			return 0, ErrTruncatedWire
		}
		return 8, nil
	case wireTypeFixed32:
		if len(rem) < 4 {
			return 0, ErrTruncatedWire
		}
		return 4, nil
	case wireTypeBytes:
		length, n := binary.Uvarint(rem)
		if n <= 0 {
			return 0, ErrTruncatedWire
		}
		if length > uint64(len(rem)-n) {
			return 0, ErrTruncatedWire
		}
		return n + int(length), nil
	default:
		return 0, fmt.Errorf("%w: %d", ErrUnknownWire, wireType)
	}
}
```

**Banglish explanation:** `default` branch ta-i holo Protobuf er forward compatibility er secret sauce! Jokhon v2 producer ekta notun field (dhorun tag `16`, wire type `2` string) add kore, tokhon ei v1 decoder `fieldNum == 16` chine na — kintu `wireType == 2` dekhe bujhe ney prothom varint ta holo byte length, ar thik totagulo byte jump kore porer field e chole jay. Kono crash nai, ar v2 schema o dorkar hoy nai.

## 5. System Designer's Trade-offs

Kon serialization format choose korben seta purotai depend kore apnar **trust boundary** (public internet vs internal cluster), **schema governance maturity**, ar **traffic profile** er upor.

| Dimension | JSON | MessagePack | Protobuf | Apache Avro | FlatBuffers |
|---|---|---|---|---|---|
| Format & readability | Text (human-readable) | Binary (self-describing) | Binary (schema-first) | Binary (schema-first) | Binary (zero-copy) |
| Field names on wire | Yes (every record) | Yes (map mode) | No (numeric tags) | No (positional only) | No (vtable offsets) |
| Schema required at read | No | No | Reader schema only | Writer + Reader schema | Reader schema only |
| Typical payload vs JSON | 1.0x | 0.65x–0.75x | 0.20x–0.35x | 0.15x–0.25x | 0.30x–0.45x |
| Decode CPU speed | Slowest (1x) | Fast (2.5x–3.5x) | Very fast (6x–10x) | Very fast (7x–12x) | Instant (zero-copy parse) |
| Schema evolution safety | Weak (convention only) | Weak (convention only) | Strong (tags + `buf`) | Strongest (Registry + rules) | Strong (append-only tables) |
| Browser / `curl` debug | Native | Needs decoder tool | Needs `.proto` + tool | Needs schema + tool | Needs `.fbs` + tool |
| Best home in stack | Public REST, webhooks | Redis cache, dynamic IPC | Internal gRPC, mobile APIs | Kafka streams, data lakes | Games, ML edge, HFT |

### When to use

- **JSON:** Public REST APIs, webhooks, browser-facing endpoints, third-party integrations, ar low-to-medium traffic services (< 5,000 RPS) jekhane developer ergonomics ar debuggability shobcheye boro priority.
- **Protobuf:** Internal microservice-to-microservice communication (specially gRPC over [HTTP/2](/track-02-networking/04-http-evolution)), polyglot teams (Go + Java + TypeScript + Python) jara strict compile-time contract chay, ar mobile clients jekhane cellular bandwidth kom.
- **Apache Avro:** High-throughput [Apache Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) event pipelines, CDC streams, ar analytical data lake ingestion jekhane millions of uniform records store kora hoy ar Schema Registry already operational ache.
- **MessagePack:** Dynamic, schema-less JSON-like objects jokhon [Redis](/track-07-caching/04-redis-deep-dive) cache ba internal log collector (jemon Fluentd) e store korte hoy — jekhane `.proto` build pipeline er overhead charai 30% memory ar 3x CPU bachate chan.

### When NOT to use

- **Binary schema-first formats (Protobuf / Avro) use korben na** jokhon apnar startup er 3 jon engineer ekta early-stage MVP banacche ar schema protidin 5 bar change hocche — build pipeline, codegen, ar Schema Registry operate korar tax product velocity komiye debe.
- **Avro use korben na** direct client-server RPC te (jemon mobile app to backend) — karon client ke writer schema manage ba fetch korte hoy, ja Protobuf er tag-based model er cheye onek beshi complex.
- **JSON use korben na** high-frequency internal telemetry, real-time bidding, ba 100k+ msg/s Kafka topic e — serializing/parsing CPU ar cross-AZ network cost cloud bill er 20%+ kheye felbe.

### Pros & Cons (Binary Schema-First Approach)

**Pros:**
- **3x–5x smaller wire size** ar **5x–10x faster serialization/deserialization** with far fewer heap allocations and lower GC tail latency.
- **Compile-time contract safety:** Missing field ba type mismatch production e na giye build time ei dhora pore.
- **Enforced schema evolution:** Automated CI compatibility gates (`buf breaking`, Schema Registry) rolling deploy e silent breakage bondho kore.

**Cons:**
- **Operational & tooling overhead:** Code generation pipeline, schema repository governance, ar Schema Registry high-availability setup manage korte hoy.
- **Harder ad-hoc debugging:** `tcpdump`, Kafka console consumer, ba Redis CLI te raw bytes dekhe kichu bojha jay na — schema-aware CLI (`grpcurl`, `kcat -s avro`) lage.
- **Steeper onboarding curve:** Junior engineer ra tag reuse, ZigZag mismatch, ba proto3 zero-value semantics e bhul korte pare.

### Alternatives

- **FlatBuffers / Cap'n Proto:** Zero-copy binary serialization — memory buffer theke kono parsing ba object allocation charai direct field read kora jay. Game engine, high-frequency trading, ar low-RAM mobile/IoT device e best, kintu wire size Protobuf er cheye ektu boro ar generated API ergonomic kom.
- **CBOR (RFC 8949):** IETF-standardized binary JSON alternative (MessagePack er close cousin) — WebAuthn / passkeys, COSE, ar constrained IoT device e widely used.
- **JSON Schema + Schema Registry:** Jodi apni human-readable JSON rakhte chan kintu schema governance ar compatibility validation o chan, tahole JSON Schema Registry diye validate kora jay (CPU cost JSON-er motoi thakbe, kintu breaking change atkano jabe).
- **Apache Parquet / Apache ORC:** Row-oriented wire serialization (Protobuf/Avro) er bodole **columnar** file format — analytical OLAP query ar S3 storage er jonno 10x bhalo compression ar column pruning dey ([Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

1. **Silent Data Corruption from Reusing Deleted Protobuf Tags**
   - **Symptom:** Rolling deploy er por billing report e random negative number ba garbled string dekha jacche, kintu kono deserialization error ba exception log hocche na.
   - **Root cause:** Ekjon engineer purono unused field `int64 discount_cents = 4;` delete kore 3 mash por same tag `4` e `int64 tax_cents = 4;` boshiyeche. Kafka retention ba Redis cache e thaka purono v1 payload ekhono tag `4` e `discount_cents` carry korche, ja v2 code silently `tax_cents` hisebe pore nicche.
   - **Fix:** Deleted field er tag ar name shobshomoy `reserved 4;` ar `reserved "discount_cents";` diye lock korun, ar CI te `buf breaking --against '.git#branch=main'` mandatory korun.

2. **In-Place `int32` to `sint32` Type Swap (ZigZag Corruption)**
   - **Symptom:** Schema change merge howar por positive integer value gulo ardhak ba negative hoye jacche (`100` hoye jacche `50`, `1` hoye jacche `-1`), kono parse error chhara-i!
   - **Root cause:** `int32` ar `sint32` duitai wire type `0` (`VARINT`) use kore. Decoder kono wire-type mismatch pay na, kintu `sint32` ZigZag decode apply kore standard unsigned varint bits ke completely bhul signed number e convert kore fele.
   - **Fix:** Kakhonoi existing tag er type `int32`/`int64` theke `sint32`/`sint64` e change korben na. Notun tag number e notun field add korun, dual-write migrate korun, tarpor purono field deprecate o reserve korun.

3. **64-Bit Integer Precision Loss in JSON APIs (Snowflake ID Bug)**
   - **Symptom:** Frontend browser ba Node.js BFF theke order open korle `404 Not Found` ashe — ID ta dekha jay `7291847291847291900` hoye gese, jodio database e chilo `7291847291847291904`.
   - **Root cause:** JavaScript `JSON.parse()` shob JSON number ke IEEE 754 64-bit float e parse kore, jar exact integer limit `2^53 - 1` (`9,007,199,254,740,991`). 64-bit Snowflake ID ba nanosecond timestamp ei limit cross korlei last digit gulo silently round hoye jay.
   - **Fix:** Public JSON API ar Protobuf-JSON mapping e shob `int64`/`uint64` ID ke **JSON string** hisebe serialize korun (Protobuf er official `protojson` spec eta default-ei kore).

4. **Non-Transitive Compatibility Breaking Historical Kafka Replay**
   - **Symptom:** Disaster recovery ba analytics backfill er jonno Consumer v3 ke 7 din ager Kafka offset theke replay koratei consumer crash loop e pore jay (`AvroTypeException`).
   - **Root cause:** Schema Registry te `BACKWARD` (non-transitive) set chilo. `v1 -> v2` te field `status` remove kora hoyechilo ar `v2 -> v3` te same naam `status` diye integer add kora hoyeche. `v3` shudhu `v2` er shathe check hoyeche, `v1` er shathe na.
   - **Fix:** Production Kafka topics e shobshomoy `BACKWARD_TRANSITIVE` ba `FULL_TRANSITIVE` mode enforce korun, ar field remove kore same name e notun type add kora prohibit korun.

5. **Proto3 Zero-Value Ambiguity Wiping Out Data on Partial Updates**
   - **Symptom:** Mobile app user er shudhu phone number update korar `UpdateProfile` gRPC call pathale user er `daily_spend_limit` silently `0` hoye reset hoye jay.
   - **Root cause:** Standard Proto3 scalar field (`int64 daily_spend_limit = 5;`) default `0` thakle wire e pathano hoy na, tai server bujhte pare na client ki limit `0` set korlo naki field tai pathay nai — ar blindly `UPDATE users SET daily_spend_limit = $1` chaliye dey.
   - **Fix:** Partial update request e `google.protobuf.FieldMask` ba explicit `optional` scalar field use korun, jate server explicitly check korte pare kon field set kora hoyeche.

6. **Uncached Schema Registry Calls Causing Cascade Outage**
   - **Symptom:** Schema Registry pod 30 second er jonno restart nile puro order-processing Kafka consumer fleet timeout hoye lag spike kore.
   - **Root cause:** Custom serializer protiti message encode/decode e Schema Registry HTTP endpoint hit korchilo ba cache TTL 60 second diye rekhechilo, plus concurrent fetch deduplication (singleflight) chilo na.
   - **Fix:** Schema ID theke Schema definition mapping **immutable** — local in-memory cache e infinite TTL (bounded LRU size) use korun, in-flight request deduplicate korun, ar Schema Registry ke multi-replica HA mode e run korun.

### 1-Minute Cheat Sheet

- **Serialization = Memory Object -> Wire Bytes:** Network ar disk e pathanor jonno language-independent byte layout lagbe; deserialization ulto kaaj kore.
- **Format Selection Rule of Thumb:** Public web API = **JSON**; Internal microservice RPC / mobile = **Protobuf**; High-volume Kafka streams / data lakes = **Avro + Schema Registry**; Schema-less Redis cache = **MessagePack**; Zero-copy ultra-low-latency = **FlatBuffers**.
- **Wire Anatomy:** JSON repeats field names as text (~70–80% overhead); MessagePack packs binary types but keeps field names; Protobuf strips names and uses `(tag << 3) | wire_type` + Base-128 varint; Avro strips both names and tags (pure positional).
- **Varint & ZigZag:** Base-128 varint saves bytes on small positive ints; negative `int32`/`int64` take 10 bytes unless you use ZigZag (`sint32`/`sint64`), which shrinks `-1` to 1 byte.
- **Tag Budget:** Protobuf tags `1–15` take 1 byte, `16–2047` take 2 bytes. Reserve `1–15` for hot fields, and ALWAYS `reserved` deleted tag numbers and names.
- **Compatibility Deployment Order:** **Backward** (v2 reads v1) -> upgrade consumers first; **Forward** (v1 reads v2) -> upgrade producers first; **Full** -> upgrade in any order.
- **Always Use Transitive Mode for Event Logs:** `FULL_TRANSITIVE` / `BACKWARD_TRANSITIVE` validates against ALL historical versions (`v1..vN`), preventing replay crashes.
- **Schema Registry Wire Frame:** 5-byte prefix (`0x00` magic byte + 4-byte big-endian Schema ID) + binary payload. Cache ID lookups forever in memory so Registry outages never break live traffic.
- **Compression Does Not Fix JSON CPU:** Zstd shrinks JSON batch size close to Protobuf, but JSON deserialization still burns 6x–10x more CPU and heap allocations.
- **Watch Out for Silent Killers:** Never swap `int32` <-> `sint32` in-place, never send 64-bit IDs as JSON numbers to JS clients, and always use `optional` or `FieldMask` for partial updates in Proto3.
