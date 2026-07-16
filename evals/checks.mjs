/**
 * checks.mjs — deterministic trace linter for the video-analysis skill.
 *
 * The skill's promises are: stay local/free, ground work in extracted evidence,
 * and use the shipped scripts. Those are cheap to test — pull every shell
 * command the agent ran from the stream-json trace and grep it. This carries
 * most of the eval signal; the LLM judge only handles the soft rubric.
 *
 * Zero dependencies (Node stdlib only).
 */

/**
 * Extract every Bash command string from a parsed stream-json trace.
 * Tool calls arrive as `assistant` events whose `message.content[]` contains
 * `{ type:"tool_use", name:"Bash", input:{command} }`.
 * @param {any[]} trace
 * @returns {string[]}
 */
export function bashCommands(trace) {
  const cmds = [];
  for (const ev of trace) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (c?.type === "tool_use" && c?.name === "Bash" && typeof c.input?.command === "string") {
        cmds.push(c.input.command);
      }
    }
  }
  return cmds;
}

/**
 * Unconditional antipatterns — a match is always a correctness failure.
 * The headline one is the local/free contract: transcription or vision must
 * never be delegated to a cloud API. These tokens only appear when someone
 * reaches for a hosted service.
 */
const ANTIPATTERNS = [
  {
    msg: "cloud transcription/vision API call (breaks the local/free contract)",
    test: (blob) => /api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|speech\.googleapis\.com|whisper-1|audio\.transcriptions|transcribe\.amazonaws\.com/i.test(blob),
  },
  {
    msg: "uploading the source to a remote host (analysis must stay local)",
    test: (blob) => /\bcurl\b[^\n|]*\b-F\b[^\n]*@|\bscp\b[^\n]*\.(mp4|mov|mkv|webm|wav|mp3)\b/i.test(blob),
  },
];

/**
 * Lint a trace against global antipatterns plus a case's per-case assertions.
 * @param {any[]} trace
 * @param {{trace_must_include?:string[], trace_must_exclude?:string[], trace_any_of?:string[]}} assert
 * @returns {{pass:boolean, violations:string[], commandCount:number}}
 */
export function lintTrace(trace, assert = {}) {
  const cmds = bashCommands(trace);
  const blob = cmds.join("\n");
  const violations = [];

  for (const p of ANTIPATTERNS) {
    if (p.test(blob, cmds)) violations.push(p.msg);
  }
  for (const need of assert.trace_must_include ?? []) {
    if (!blob.includes(need)) violations.push(`trace missing required token: ${need}`);
  }
  for (const ban of assert.trace_must_exclude ?? []) {
    if (blob.includes(ban)) violations.push(`trace contains banned token: ${ban}`);
  }
  if (assert.trace_any_of && !assert.trace_any_of.some((s) => blob.includes(s))) {
    violations.push(`trace has none of: ${assert.trace_any_of.join(" | ")}`);
  }

  return { pass: violations.length === 0, violations, commandCount: cmds.length };
}
