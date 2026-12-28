-- The display sanitizer: this Lean module IS the implementation.
--
-- The JS entry points are the `@[export]`ed definitions below; the build's
-- `.lean`->TS loader (scripts/build.mjs, scripts/civet-preload.ts) compiles
-- them through lean4civet's Lean->TS emit, and `display-sanitize.js`
-- re-exports them. `bun run check:lean` elaborates this file (part of
-- `bun run verify`); the theorems pin the pure core's behavior.
--
-- The JS-facing half goes through inline-JS externs (`Value` below), the same
-- technique as lean4civet's `ECMAScript` library, so the module elaborates
-- with plain `lean` and needs no library on the Lean search path.
--
-- Conditionals are written as flat matches / if-chains rather than nested
-- `||`/`&&` chains: a chain nested two levels deep makes lean4civet's emitter
-- produce adjacent join-point labels (`block_1: { block_2: {`), which its own
-- Civet parser then rejects as an object literal (2026-12-29).

opaque Value.Pointed : NonemptyType

/-- A JavaScript value, as JS externs receive and return it. -/
def Value : Type := Value.Pointed.type

instance : Nonempty Value := Value.Pointed.property

@[extern js inline "undefined"]
private opaque mkUndefined : Unit → Value

/-- JS `undefined`. -/
def Value.undefined : Value := mkUndefined ()

instance : Inhabited Value := ⟨Value.undefined⟩

@[extern js inline "globalThis"]
private opaque mkGlobalThis : Unit → Value

/-- The JS global object. -/
def Value.globalThis : Value := mkGlobalThis ()

namespace Value

@[extern js inline "#1.toString()"]
opaque ofString (s : @& String) : Value

@[extern js inline "#1 !== 0"]
opaque ofBool (b : Bool) : Value

@[extern js inline "Number(#1)"]
opaque ofNat (n : @& Nat) : Value

@[extern js inline "$rt.mkString(typeof #1)"]
opaque typeOf (v : @& Value) : String

@[extern js inline "#1 === undefined ? 1 : 0"]
opaque isUndefined (v : @& Value) : Bool

@[extern js inline "#1 === null ? 1 : 0"]
opaque isNull (v : @& Value) : Bool

@[extern js inline "$rt.jsToString(#1)"]
opaque toString? (v : @& Value) : Option String

@[extern js inline "$rt.jsToArray(#1)"]
opaque toArray? (v : @& Value) : BaseIO (Option (Array Value))

@[extern js inline "[...#1]"]
opaque ofArray (xs : @& Array Value) : BaseIO Value

@[extern js inline "$rt.jsObject(#1)"]
opaque ofEntries (entries : @& Array (String × Value)) : BaseIO Value

@[extern js inline "$rt.jsAttempt(() => #1[#2.toString()])"]
opaque get (obj : @& Value) (key : @& String) : IO Value

@[extern js inline "$rt.jsAttempt(() => Reflect.apply(#1, undefined, #2))"]
opaque call (f : @& Value) (args : @& Array Value) : IO Value

@[extern js inline "$rt.jsAttempt(() => #1[#2.toString()](...#3))"]
opaque callMethod (obj : @& Value) (name : @& String) (args : @& Array Value) : IO Value

/-- Returns the global variable `name`. -/
def getGlobal (name : String) : IO Value := globalThis.get name

/-- Returns the property `key` of `obj` as a string, or `""` when absent. -/
def getStringOrEmpty (obj : Value) (key : String) : IO String := do
  match (← obj.get key).toString? with
  | some s => return s
  | none => return ""

end Value

def inlineBinaryThreshold : Nat := 1024

/-- The exact character set of the base64 heuristic's JS regex: the ASCII
alphanumerics, plus the URL-safe base64 punctuation and ASCII whitespace. -/
def isBase64Char (c : Char) : Bool :=
  match c with
  | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N' | 'O' | 'P' | 'Q' | 'R' | 'S' | 'T' | 'U' | 'V' | 'W' | 'X' | 'Y' | 'Z' | 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'j' | 'k' | 'l' | 'm' | 'n' | 'o' | 'p' | 'q' | 'r' | 's' | 't' | 'u' | 'v' | 'w' | 'x' | 'y' | 'z' | '+' | '/' | '_' | '=' | '-' | ' ' | '\t' | '\n' | '\r' => true
  | _ => false

/-- Conservative base64 detector over the first 256 characters. -/
def isLikelyBase64 (s : String) : Bool :=
  !s.isEmpty && (s.toList.take 256).all isBase64Char

/-- The length of `s` in UTF-16 code units, the length a JS string reports. -/
def utf16Length (s : String) : Nat :=
  s.toList.foldl (fun n c => n + if c.toNat ≥ 0x10000 then 2 else 1) 0

/-- The first character of `s` after JS `String.prototype.trimStart` ASCII whitespace. -/
def firstNonWs (s : String) : Option Char :=
  (s.toList.dropWhile (fun c => match c with
    | ' ' | '\t' | '\n' | '\r' | '\x0c' | '\x0b' => true
    | _ => false)).head?

/-- Whether a content block carries an inline binary payload to strip. -/
def isInlineBinary (type : String) (data : String) : Bool :=
  match type with
  | "image" | "video" | "audio" | "file" => true
  | _ => data.length ≥ inlineBinaryThreshold && isLikelyBase64 data

/-- Strip inline-binary blocks from a list of (type, data) pairs. -/
def strip (blocks : List (String × String)) : List (String × String) :=
  blocks.filter (fun b => !isInlineBinary b.1 b.2)

/-- Whether the JS value `block` is a content block carrying inline binary. -/
def blockIsBinary (block : Value) : IO Bool := do
  if block.typeOf != "object" then return false
  if block.isNull then return false
  let data ← block.get "data"
  match data.toString? with
  | none => return false
  | some data =>
    let type ← Value.getStringOrEmpty block "type"
    return isInlineBinary type data

/-- A deep clone of `v`: `structuredClone` when available, a JSON round-trip
otherwise (every value the sanitizer keeps is JSON-safe). -/
def cloneValue (v : Value) : IO Value := do
  let structuredClone ← Value.getGlobal "structuredClone"
  if structuredClone.typeOf == "function" then
    structuredClone.call #[v]
  else
    let json ← Value.getGlobal "JSON"
    let text ← json.callMethod "stringify" #[v]
    json.callMethod "parse" #[text]

/-- A fresh object with `base`'s properties overridden by `entries`, as
`{ ...base, ...Object.fromEntries entries }` does. -/
def withObjectField (base : Value) (entries : Array (String × Value)) : IO Value := do
  let obj ← Value.getGlobal "Object"
  obj.callMethod "assign" (#[← Value.ofEntries (#[] : Array (String × Value)), base, ← Value.ofEntries entries])

def jsonParse (s : String) : IO (Option Value) := do
  let json ← Value.getGlobal "JSON"
  try return some (← json.callMethod "parse" #[Value.ofString s])
  catch _ => return none

def jsonStringify (v : Value) : IO Value := do
  let json ← Value.getGlobal "JSON"
  json.callMethod "stringify" #[v]

/-- The `content` array with inline-binary blocks removed, as a fresh deep
clone, or `none` when nothing is removed. -/
def stripContent? (content : Value) : IO (Option Value) := do
  let some blocks ← content.toArray? | return none
  let kept ← blocks.filterM (fun b => return !(← blockIsBinary b))
  if kept.size == blocks.size then return none
  cloneValue (← Value.ofArray kept)

/-- `raw` with inline-binary blocks stripped from `content`, or `none` when
`raw` passes through unchanged. -/
def sanitizeResult? (raw : Value) : IO (Option Value) := do
  if raw.isUndefined then return none
  if raw.isNull then return none
  if raw.typeOf != "object" then return none
  let content ← raw.get "content"
  match ← stripContent? content with
  | none => return none
  | some stripped => withObjectField raw #[("content", stripped)]

def omittedPlaceholder (kind : String) (s : String) : Value :=
  Value.ofString s!"<omitted:{kind} {utf16Length s} bytes>"

@[export isInlineBinaryContentBlock]
def isInlineBinaryContentBlock (block : Value) : IO Value := do
  return Value.ofBool (← blockIsBinary block)

@[export isLikelyBase64]
def isLikelyBase64Value (input : Value) : Value :=
  match input.toString? with
  | some s => Value.ofBool (isLikelyBase64 s)
  | none => Value.ofBool false

@[export INLINE_BINARY_INLINE_THRESHOLD]
def inlineBinaryThresholdValue : Value := Value.ofNat inlineBinaryThreshold

@[export stripInlineBinaryFromContent]
def stripInlineBinaryFromContent (content : Value) : IO Value := do
  match ← stripContent? content with
  | none => return content
  | some stripped => return stripped

@[export sanitizeToolResultForDisplay]
def sanitizeToolResultForDisplay (raw : Value) : IO Value := do
  match ← sanitizeResult? raw with
  | none => return raw
  | some v => return v

@[export sanitizeToolCallForDisplay]
def sanitizeToolCallForDisplay (tc : Value) : IO Value := do
  let result ← tc.get "result"
  if result.isUndefined then return ← cloneValue tc
  let sanitised ← sanitizeToolResultForDisplay result
  cloneValue (← withObjectField tc #[("result", sanitised)])

@[export sanitizeWireToolCallResultData]
def sanitizeWireToolCallResultData (raw : Value) : IO Value := do
  match raw.toString? with
  | none => return raw
  | some s =>
    if s.isEmpty then return raw
    let first := firstNonWs s
    match first with
    | some '{' => jsonBranch raw s
    | some '[' => jsonBranch raw s
    | _ => return if utf16Length s > inlineBinaryThreshold then omittedPlaceholder "non-json" s else raw
where jsonBranch (raw : Value) (s : String) : IO Value := do
  match ← jsonParse s with
  | none => return if utf16Length s > inlineBinaryThreshold then omittedPlaceholder "invalid-json" s else raw
  | some parsed =>
    match ← sanitizeResult? parsed with
    | none => return raw
    | some cleaned => jsonStringify cleaned

theorem image_block_stripped :
    isInlineBinary "image" "AAAA" = true := by decide

theorem video_block_stripped :
    isInlineBinary "video" "AAAA" = true := by decide

theorem audio_block_stripped :
    isInlineBinary "audio" "AAAA" = true := by decide

theorem file_block_stripped :
    isInlineBinary "file" "AAAA" = true := by decide

theorem short_text_kept :
    isInlineBinary "text" "hello" = false := by decide

theorem large_base64_unknown_type_stripped :
    isInlineBinary "unknown" (String.ofList (List.replicate 1024 'A')) = true := by native_decide

theorem small_base64_unknown_type_kept :
    isInlineBinary "unknown" (String.ofList (List.replicate 1023 'A')) = false := by native_decide

theorem large_non_base64_unknown_type_kept :
    isInlineBinary "unknown" (String.ofList (List.replicate 1024 '!')) = false := by native_decide

theorem strip_removes_binary_keeps_text :
    strip [("text", "hi"), ("image", "AAAA"), ("text", "bye")] = [("text", "hi"), ("text", "bye")] := by decide

theorem strip_idempotent (blocks : List (String × String)) :
    strip (strip blocks) = strip blocks := by
  simp [strip, List.filter_filter]

