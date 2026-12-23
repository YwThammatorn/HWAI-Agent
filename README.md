# HWAI Grading Agent — AI ช่วยตรวจงาน UX/UI

ระบบช่วยอาจารย์ตรวจงาน UX/UI จากไฟล์ Figma ด้วย **criterion agent** — agent หนึ่งตัวต่อหนึ่งเกณฑ์ใน rubric
ที่เลือก tool ค้น node tree เอง เก็บหลักฐาน (node id + ค่าจริงจาก snapshot) แล้วให้คะแนนตามระดับที่ rubric นิยาม
ผลทุกชิ้นอยู่ในสถานะ `awaiting-instructor` จนกว่าอาจารย์จะยืนยัน

## commit version remark (from dev)

- ตอนนี้มี agent เฉพาะเกณฑ์ **C4** (Layout, Spacing & Alignment) — เกณฑ์อื่นใน rubric จะได้ `needs-human` (ให้อาจารย์ตรวจเอง)
- รับเฉพาะชิ้นงาน **Figma Link** (ยังไม่รองรับ PDF / รูปภาพ)
- ยกเลิกชั้นกฎ (ตรวจด้วยโค้ดล้วน) ของ pipeline เก่าแล้ว: ไม่มี `rule_kind` / `rule_param` / `RuleSpec` — `layer` เหลือ `agent` (ให้ agent ตรวจ) หรือ `human` (อาจารย์ตรวจเอง ไม่เรียก agent)
- evaluation module ยังไม่ได้ทดสอบกับงานกลุ่ม และเมตริกยังไม่ได้ตรวจด้วยการคำนวณมือ
- figma url ต้องมี `node-id` (คลิกเลือก frame แล้ว Copy link to selection)
- โมเดลใน vLLM **เปลี่ยนได้ในอนาคต** — ตอนนี้ใช้ `Qwen/Qwen3-4B-Instruct-2507` เพื่อทดสอบเท่านั้น เปลี่ยนที่ `LLM_MODEL` / `LLM_BASE_URL` ใน `.env` ไม่ต้องแก้โค้ด (ใช้ `npm run eval:llm` เทียบโมเดลก่อนเปลี่ยน) + อ่าน Vllm-cluster-guide.md ใน material/guides เพื่อดูเกณฑ์การเลือกได้
- **ยังไม่ได้ทำ logic กรองว่า frame ไหนเป็น "หน้าจอ" ที่ต้องตรวจ** — ตอนนี้ Agent เห็นทุก frame ระดับบนสุดตามกฎใน `buildNodeIndex()` (เช่น หน้า `design system` ที่เป็นแผ่นรวม component ก็ถูกนับ และอาจทำให้ผลตรวจเพี้ยน)
- logic ตรวจงานหลาย submission น่าจะเป็นตรวจทีละงาน ไม่ Parellel (ไม่แน่ใจ ต้องดูในโค้ดอีกที)

## เริ่มต้นใช้งาน

```bash
npm install                 # โปรเจกต์ไม่มี dependency ภายนอก (ใช้ node built-in ล้วน)
cp .env.example .env        # แล้วใส่ GROQ_API_KEY / FIGMA_API_KEY
npm run server              # เปิด web UI ที่ http://localhost:3000 (อ่าน .env ผ่าน --env-file)
```

ต้องการ Node 22.6+ (`--experimental-strip-types`) และตัวแปรใน `.env`:

| ตัวแปร | จำเป็น | คำอธิบาย |
|---|---|---|
| `GROQ_API_KEY` | ✓ (ยกเว้นโหมด Mock) | จาก [console.groq.com](https://console.groq.com) |
| `FIGMA_API_KEY` | แนะนำ | Figma > Settings > Personal Access Tokens — ถ้าไม่มี ระบบจะหา snapshot จาก `materials/node_tree_responses/` แทน |
| `AGENT_MODEL` | — | โมเดลของ agent (ค่าเริ่มต้น `qwen/qwen3.8-27b`) |
| `AGENT_MAX_TOOL_CALLS` | — | จำนวน tool call สูงสุดต่อเกณฑ์ (ค่าเริ่มต้น 8) |
| `AGENT_TPM_LIMIT` | — | โควตา token ต่อนาทีของ Groq ที่ใช้ชะลอการส่งล่วงหน้า (ค่าเริ่มต้น 0 = ปิด, Groq ตั้ง 7000 ได้) |
| `AGENT_MAX_TOKENS` | — | เพดาน token ของคำตอบต่อรอบ (ค่าเริ่มต้น 1024) |
| `PORT` | — | พอร์ตของ web server (ค่าเริ่มต้น 3000) |

## วิธีใช้งาน (Web UI)

1. เปิดเบราว์เซอร์ไปที่ `http://localhost:3000`
2. อัปโหลดไฟล์ **Rubric (.csv)** — ดูรูปแบบด้านล่าง
3. เพิ่มชิ้นงานเป็น **Figma Link** — URL ของไฟล์ที่เปิด "Anyone with the link → can view" และมี `node-id`
4. กด **เริ่มให้คะแนน** (`POST /api/grade`)
5. ดูผลคะแนนรายเกณฑ์ + หลักฐาน + tool call trace + บันทึกสืบย้อน
6. (ถ้ามี) อัปโหลด **Ground Truth (.csv)** แล้วกด **เทียบกับ Ground Truth** (`POST /api/evaluate`)
7. ดูผล evaluation (QWK, Agreement, Bias, MAE) + Export CSV

---

## โครงสร้างโฟลเดอร์

```
src/
├── types.ts                     ชนิดข้อมูลกลาง (Rubric, Criterion, CriterionScore, GradingRecord, TraceEntry)
├── main/                        ท่อหลักฝั่งระบบ
│   ├── agent-grade.ts           ตัวเดินท่อ agentGrade() — ฟังก์ชันเดียวที่ /api/grade เรียก
│   ├── anonymize.ts             ถอดตัวตนจาก snapshot + assertClean()
│   ├── adapter/                 แหล่งข้อมูล Figma
│   │   ├── figma-api.ts         parseFigmaUrl() (design / file / proto + node-id)
│   │   ├── node-index.ts        FigmaSnapshot, fetchFigmaSnapshot(), buildNodeIndex()
│   │   ├── snapshot-loader.ts   loadSnapshot(): Figma API → fallback ไฟล์ local
│   │   └── local-snapshot.ts    ตัด subtree จาก raw response ใน materials/node_tree_responses/
│   └── web/
│       ├── server.ts            HTTP server + /api/grade, /api/evaluate, /api/health
│       ├── rubric.ts            parseCsvRubric() — CSV → Rubric
│       ├── ground-truth.ts      parseGroundTruthCsv() — CSV → GroundTruthData
│       ├── eval/evaluation.ts   QWK, Agreement, Bias, MAE + Export CSV
│       └── public/index.html    Web UI
└── agent/                       criterion agents
    ├── C4/
    │   ├── criterion-agent.ts   runCriterionAgent() — tool-calling loop กลางที่ทุกเกณฑ์ใช้
    │   ├── c4-layout-agent.ts   system prompt + validateC4Submit() ของเกณฑ์ C4
    │   ├── registry.ts          CRITERION_AGENTS — จับคู่ criterion id → agent
    │   ├── llm-client.ts        OpenAICompatAgentLLM, GroqAgentLLM, VllmAgentLLM
    │   ├── guarded-llm.ts       GuardedAgentLLM — assertClean ทุก request
    │   ├── mock-llm.ts          MockAgentLLM — สำหรับปุ่ม Mock / เทสต์
    │   ├── c4-demo.ts           CLI รัน agent C4 ครบวงจร
    │   └── c4-tools-demo.ts     CLI ทดสอบ tools โดยไม่ใช้ LLM
    └── tools/                   Evidence Retrieval Tools (ใช้ร่วมทุก agent)
        ├── index.ts             CRITERION_AGENT_TOOLS, TOOLS_BY_NAME
        ├── tool-types.ts
        ├── list-frames.ts       list_frames
        ├── search-nodes.ts      search_nodes
        ├── get-node.ts          get_node
        ├── get-children.ts      get_children
        └── analyze-spacing.ts   analyze_spacing (คำนวณ spacing ด้วยโค้ด ไม่ให้ LLM คำนวณเอง)
test/                            เทสต์ (node:test)
materials/                       ไฟล์ทดสอบ / snapshot / ผลรัน (อยู่ใน .gitignore)
```

---

## ท่อการตรวจ (agent pipeline)

`POST /api/grade` (`src/main/web/server.ts`) ทำงานทีละชิ้นงาน:

```
parseCsvRubric(rubricCsv)
เลือก LLM: GroqAgentLLM (GROQ_API_KEY, AGENT_MODEL) หรือ MockAgentLLM (useMock)
ต่อชิ้นงาน:
  loadSnapshot({ url, apiKey: FIGMA_API_KEY })      ← Figma API ครั้งเดียว / fallback ไฟล์ local
  agentGrade({ snapshot, rubric, llm, identity, externalUseConsent: true, ... })
    0. ยามนโยบาย    assertMayLeaveFaculty()          ← LLM นอกคณะต้องมีความยินยอมรายชิ้น
    1. ถอดตัวตน      anonymizeSnapshot()              ← ชื่อ / รหัส / อีเมล / ชื่อกลุ่ม / ชื่อไฟล์ → alias S-xxxxxxxx
    2. สร้าง index    buildNodeIndex(snapshot ที่ถอดแล้ว) ← ครั้งเดียว agent ค้นต่อโดยไม่เรียก Figma ซ้ำ
    3. ห่อ LLM       new GuardedAgentLLM(llm, forbidden) ← assertClean() กับทุก request ที่ส่งออก
    4. ทีละเกณฑ์      getAgentFactory(criterion.id)
         มี agent  → runCriterionAgent() → agentResultToCriterionScore()
         ไม่มี      → needsHuman, agentStatus: 'no-agent'
         error     → needsHuman, agentStatus: 'error' (เกณฑ์อื่นยังตรวจต่อ)
    5. รวมคะแนน     weightedTotal นับเฉพาะเกณฑ์ที่ไม่ needsHuman
    6. บันทึก        trace[] + toolCalls[] + gradedCriteria
       → status: 'awaiting-instructor'
```

### Registry ของ criterion agent

`src/agent/C4/registry.ts` จับคู่ criterion id ใน rubric กับ config ของ agent (system prompt + validator)
anchor/levels มาจาก rubric CSV ไม่ฝังในโค้ด

```ts
export const CRITERION_AGENTS: Record<string, AgentFactory> = {
  C4: (criterion, index) => ({
    criterionId: criterion.id,
    systemPrompt: buildC4SystemPrompt(index, criterion),
    validateSubmit: validateC4Submit,
  }),
};
```

เพิ่ม agent เกณฑ์ใหม่ = เขียน system prompt + `validateSubmit` แล้วเพิ่มหนึ่งบรรทัดในตารางนี้ — ไม่ต้องแตะ `server.ts` หรือ `agent-grade.ts`
**Registry.ts ใช้ชั่วคราวในกรณีที่ยังไม่มี Orchestrator Agent และแนวคิด Generic Criterion Agent Runtime**

### Tool-calling loop (`runCriterionAgent`)

- โมเดลเลือก tool เอง (`list_frames`, `search_nodes`, `get_node`, `get_children`, `analyze_spacing`) แล้วส่งคำตอบผ่าน tool `submit_result` หรือ JSON ในข้อความ
- เงื่อนไขหยุด: `maxToolCalls` (ค่าเริ่มต้น 8), `maxResultChars` (15,000 ตัวอักษร), `maxWallMs` (180 วินาที) — หมดงบแล้วบังคับให้ตอบทันที
- คำตอบทุกทางผ่าน `validateSubmit` ของเกณฑ์: level ต้องอยู่ในช่วง rubric, node id ที่อ้างต้องมีจริง, ค่าต้องตรง snapshot
- หลักฐานที่ไม่ผ่านถูกตัดทิ้งและเก็บใน `evidence_rejected` — ถ้าผลไม่ใช่ `completed` → `needsHuman`

---

## ตัวต่อ LLM (`src/agent/C4/llm-client.ts`)

ทุกตัวใช้ OpenAI-compatible `POST /v1/chat/completions` พร้อม `tools[]` (temperature 0)

| ตัวต่อ | ใช้เมื่อไร | ต่อกับอะไร |
|---|---|---|
| **`GroqAgentLLM`** | **ตัวที่ web server ใช้ตอนนี้** | Groq API (`qwen/qwen3.8-27b` หรือ `AGENT_MODEL`) — ข้อมูลออกนอกคณะ จึงต้องผ่านชั้นถอดตัวตน |
| `VllmAgentLLM` | เครื่อง GPU ของภาควิชา | vLLM endpoint ภายใน ไม่ต้องใช้คีย์ (ชื่อขึ้นต้น `vllm:` ผ่านยามนโยบายได้เอง) — ตั้ง `LLM_BASE_URL` + `LLM_MODEL` ใน `.env` แล้ว server/CLI จะใช้ vLLM แทน Groq (รายละเอียดใน `.env.example`, ค่าจัดการใน `src/agent/C4/llm-config.ts`) · เทียบโมเดลด้วย `npm run eval:llm` |
| `MockAgentLLM` (`mock-llm.ts`) | ปุ่ม Mock / เทสต์ | ไม่ต่อกับอะไร — เรียก `list_frames` แล้วส่ง level 0 พร้อมป้าย `[MOCK]` (ห้ามนำคะแนนไปใช้) |
| `GuardedAgentLLM` (`guarded-llm.ts`) | ห่อทุกตัวใน `agentGrade()` | เรียก `assertClean()` กับข้อความทั้งหมดก่อนส่งต่อ |

`OpenAICompatAgentLLM` (คลาสแม่) มี retry ในตัว: รอตามเวลาที่ Groq แจ้งเมื่อเจอ 429 และลองใหม่เมื่อโมเดลสร้าง tool call ผิดรูป (`tool_use_failed`)

---

## นโยบายที่ถูกบังคับด้วยโค้ด

| กฎ | บังคับที่ไหน | เทสต์ |
|---|---|---|
| LLM นอกคณะใช้ได้เฉพาะชิ้นงานที่ยินยอม | `assertMayLeaveFaculty()` ใน `src/main/agent-grade.ts` | `agent-grade.test.ts` |
| ข้อมูลระบุตัวตนห้ามหลุดไปกับ request | `anonymizeSnapshot()` + `GuardedAgentLLM` → `assertClean()` | `anonymize.test.ts` |
| ให้คะแนนนอกระดับ / อ้างหลักฐานปลอมไม่ได้ | `validateC4Submit()` ใน `src/agent/C4/c4-layout-agent.ts` | `c4-agent.test.ts`, `c4-property-validation.test.ts` |
| ไม่เดาคะแนนเกณฑ์ที่ไม่มี agent | `getAgentFactory()` → `needsHuman` | `agent-grade.test.ts` |
| นักศึกษายังไม่เห็นคะแนน | `status: 'awaiting-instructor'` เสมอ | — |

ข้อจำกัดของการถอดตัวตน: ถอดได้เฉพาะข้อความที่ระบบถือ (ชื่อ node, ข้อความใน TEXT node, ชื่อไฟล์) — ชื่อที่อยู่ในพิกเซลของรูปภาพมองไม่เห็น

---

## ตรวจงานจาก Figma Link

### ตั้งค่า

1. ไปที่ Figma > Settings > **Personal Access Tokens** แล้วสร้าง token ใหม่
2. ใส่ใน `.env`: `FIGMA_API_KEY=figd_xxxxxxxxxxxxxxxxxxxxxxxx`
3. ในไฟล์ Figma: **Share** > **"Anyone with the link"** > **"can view"**
**ใช้ Personal Access Token สำหรับทดสอบเท่านั้น ระบบจริงจะใช้ OAuth ด้วยเมลนักศึกษา**

### URL ที่รองรับ

```
https://www.figma.com/design/<key>/<name>?node-id=0-1
```

- รองรับ `figma.com/design/`, `figma.com/file/`, `figma.com/proto/` (`src/main/adapter/figma-api.ts`)
- ต้องมี `?node-id=` เพื่อระบุส่วนที่ตรวจ ถ้าไม่มีจะ error

### การโหลด snapshot (`src/main/adapter/snapshot-loader.ts`)

1. มี `FIGMA_API_KEY` → `GET https://api.figma.com/v1/files/:key?ids=:nodeId&depth=10` ครั้งเดียว
2. Figma API ตอบผิดพลาด (เช่น 429) → fallback หา subtree ที่ node-id ตรงกันในไฟล์ `.json` ของ `materials/node_tree_responses/` (บันทึกลง trace ว่าเป็น origin `file`)
3. ไม่มี `FIGMA_API_KEY` → หาในโฟลเดอร์ local ก่อน ไม่พบจึงแจ้งให้ตั้งคีย์

ระบบใช้เฉพาะ node tree (ชื่อ, bbox, auto layout, ข้อความ, สี) — ไม่ได้ดึงรูปภาพของ frame

---

## Criterion Agent C4 — Layout, Spacing & Alignment

ตามแนวทาง Agent Criterion Guide — agent ตรวจเกณฑ์เดียวแบบ **Agentic Evidence Retrieval**
rubric อ้างอิง `UXUI_Final_Rubric.xlsx` (C4 · 10/75 คะแนน · CLO1, CLO3 · ระดับ 0–3)
ในท่อเว็บ anchor/levels มาจาก rubric CSV; ค่าคงที่ `C4_CRITERION` ใน `c4-layout-agent.ts` ใช้กับ CLI

### ผลตรวจ (Structured JSON)

```json
{
  "criterion_id": "C4",
  "level": 1,
  "reason": "พบความไม่สม่ำเสมอของ spacing/padding หลายจุดข้ามหน้าจอ...",
  "evidence": [{ "node_ids": ["2:13"], "property": "gaps",
                 "observed_values": [0,0,0,0,0,0,0], "unit": "px" }],
  "coverage": { "frames_total": 3, "frames_inspected": 3 },
  "status": "completed"
}
```

แปลงเป็น `CriterionScore` ด้วย `agentResultToCriterionScore()` (`criterion-agent.ts`) — `c4ResultToCriterionScore()` เป็นตัวห่อของ C4
CLI แปลง level เป็นคะแนนเชิงเส้นด้วย `levelToPoints()` (level 2 → 2/3×10 ≈ 6.67) — **ต้องให้อาจารย์ยืนยันวิธีแปลงก่อนใช้จริง**

### รัน CLI

```bash
# ทดสอบ tools โดยไม่ใช้ LLM (ตรวจผลด้วยมือได้)
node --experimental-strip-types src/agent/C4/c4-tools-demo.ts \
    --snapshot materials/node_tree_responses/HWAI_test_66010123_NodeTree.json

# รัน agent จริง (ต้องมี GROQ_API_KEY; ใช้ --url ต้องมี FIGMA_API_KEY หรือไฟล์ local)
node --experimental-strip-types --env-file=.env src/agent/C4/c4-demo.ts \
    --snapshot materials/node_tree_responses/HWAI_test_66010123_NodeTree.json \
    --student="66010123:ชื่อ นามสกุล"

node --experimental-strip-types --env-file=.env src/agent/C4/c4-demo.ts \
    --url="https://www.figma.com/design/<key>/<name>?node-id=0-1" \
    [--local=<raw-response.json>] [--node=2-13]
```

ตัวเลือกของ `c4-demo.ts`: `--snapshot` / `--url` (+ `--local`, `--node`), `--student="<id>:<name>"` (ใส่ซ้ำได้ — ถูกถอดตัวตนและกันด้วย `GuardedAgentLLM`),
`--model`, `--max-tool-calls`, `--log-llm=true` (หลังตรวจเสร็จ บันทึก request-response ดิบกับโมเดลทุกรอบลง `materials/evaluation_result/llm-log-*.json` ไว้ debug), `--out` (ค่าเริ่มต้น `materials/evaluation_result/c4-result-*.json` — คะแนน + evidence + tool call trace)

---

## รูปแบบ CSV Rubric

```csv
criterion_id,criterion_name,weight,max,layer,cloIds,level_score,level_label,level_anchor
C3,ลำดับสายตา,0.5,3,agent,CLO2;CLO3,0,ไม่ผ่าน,ไม่มีลำดับความสำคัญ
C3,ลำดับสายตา,0.5,3,agent,CLO2;CLO3,3,ดีมาก,ทุกหน้ามีจุดนำสายตาเดียว
C4,"Layout, Spacing & Alignment",0.5,3,agent,CLO1;CLO3,0,ไม่ผ่าน,ขาดระบบ Layout อย่างชัดเจน
C4,"Layout, Spacing & Alignment",0.5,3,agent,CLO1;CLO3,3,ดีมาก,ระยะห่างสม่ำเสมอทั่วทั้งแอป
```

- คอลัมน์ที่ต้องมี: `criterion_id, criterion_name, weight, max, cloIds, level_score, level_label, level_anchor`
- `layer` เป็นตัวเลือก: `agent` (ค่าเริ่มต้น) หรือ `human` (อาจารย์ตรวจเอง → `needs-human`, สถานะ `human-only`); `rule` ถูกปฏิเสธ
- CSV เก่าที่ยังมีคอลัมน์ `rule_kind` / `rule_param` อ่านได้ — คอลัมน์ถูกข้าม
- header ของ CLO ใช้ชื่อ `cloIds` เท่านั้น (ไม่สนตัวพิมพ์เล็ก/ใหญ่); ค่าคั่นด้วย `;`
- เกณฑ์เดียวกันมีหลายแถว (คนละ `level_score`); anchor ที่ขึ้นบรรทัดใหม่ในเครื่องหมายคำพูด (จาก Excel) อ่านได้
- น้ำหนักรวมต้องเท่ากับ 1.0
- ในตัวอย่างนี้ C3 ยังไม่มี agent → ได้ `needs-human`

## รูปแบบ CSV Ground Truth

ใช้เทียบคะแนน AI กับคะแนนอาจารย์ (`src/main/web/ground-truth.ts`)

### แบบที่ 1: Long Format (แนะนำ)

```csv
submission_id,criterion_id,score,reason
S001,C4,3,ระยะห่างสม่ำเสมอ
S002,C4,1,padding ไม่เท่ากันหลายจุด
```

### แบบที่ 2: Wide Format

```csv
submission_id,C3_score,C3_reason,C4_score,C4_reason
S001,2,บางส่วน,3,สม่ำเสมอ
```

### คอลัมน์ที่รองรับ

| คอลัมน์ | ชื่อที่รองรับ (ตัวอย่าง) | คำอธิบาย |
|---------|--------------|----------|
| **submission_id** | `submission_id`, `student_id`, `file_name`, `รหัสชิ้นงาน`, `รหัสนักศึกษา`, `ชื่อไฟล์` | รหัสชิ้นงาน (ต้องตรงกับที่กรอกใน UI) |
| **criterion_id** | `criterion_id`, `criterion`, `รหัสเกณฑ์`, `เกณฑ์` | รหัสเกณฑ์ (ต้องตรงกับ rubric) |
| **score** | `score`, `grade`, `points`, `คะแนน` | คะแนนจากอาจารย์ (ตัวเลข) |
| **reason** | `reason`, `comment`, `feedback`, `เหตุผล`, `คำอธิบาย` | เหตุผลประกอบคะแนน |

> **หมายเหตุ:** คอลัมน์ student_name, group_name เป็น optional

## เมตริก Evaluation (`src/main/web/eval/evaluation.ts`, ตามเอกสาร 03-ai-rl-research §2.3–2.5)

| เมตริก | คำอธิบาย | เกณฑ์ความสำเร็จ |
|--------|----------|------------------|
| **Exact Agreement** | คะแนนตรงกันพอดี | ≥ 70% |
| **Adjacent Agreement** | ห่างไม่เกิน 1 ระดับ | ≥ 90% |
| **QWK** | Quadratic Weighted Kappa (+ 95% CI) | CI lower ≥ 0.60 |
| **Bias** | Mean Signed Error (AI − GT, บอกทิศ) | \|Bias\| < 0.25 ระดับ |
| **MAE** | Mean Absolute Error | ใช้ประกอบ |

ความถูกต้องของหลักฐาน (node id มีจริง + ค่าตรง snapshot) ตรวจตอนให้คะแนนใน `validateSubmit` ไม่ได้อยู่ในโมดูล evaluation

---

## ทดสอบ

```bash
npm test    # node --test test/*.test.ts — รันได้โดยไม่ต้องมี API key (ใช้ LLM ปลอม)
```

| ไฟล์เทสต์ | ครอบคลุม |
|---|---|
| `node-index.test.ts`, `local-snapshot.test.ts` | NodeIndex, ตัด subtree จากไฟล์ local |
| `c4-tools.test.ts` | Evidence Retrieval Tools |
| `c4-agent.test.ts`, `c4-property-validation.test.ts` | tool-calling loop + validation ของ C4 |
| `llm-client.test.ts` | retry เมื่อโมเดลเรียก tool ผิดรูป (`tool_use_failed`) |
| `agent-grade.test.ts`, `anonymize.test.ts` | ท่อ agentGrade, ยามนโยบาย, ถอดตัวตน |
| `rubric.test.ts`, `evaluation.test.ts` | CSV rubric, ground truth, เมตริก |

> ตอนนี้ import ในไฟล์เทสต์ยังอ้าง path ก่อนจัดโฟลเดอร์ — ดูรายการใน "commit version remark" ด้านบน
