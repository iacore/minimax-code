-- Pure Lean model of the display sanitizer
-- (`packages/agent-core/src/event-bridge/display-sanitize.civet`).
-- Checked by `bun run check:lean` (part of `bun run verify`).

def inlineBinaryThreshold : Nat := 1024

def isBase64Char (c : Char) : Bool :=
  c.isAlphanum || c == '+' || c == '/' || c == '_' || c == '=' || c == '-' || c == ' ' || c == '\t' || c == '\n' || c == '\r'

/-- Conservative base64 detector over the first 256 characters. -/
def isLikelyBase64 (s : String) : Bool :=
  !s.isEmpty && (s.toList.take 256).all isBase64Char

/-- Whether a content block carries an inline binary payload to strip. -/
def isInlineBinary (type : String) (data : String) : Bool :=
  type == "image" || type == "video" || type == "audio" || type == "file"
    || (data.length >= inlineBinaryThreshold && isLikelyBase64 data)

/-- Strip inline-binary blocks from a list of (type, data) pairs. -/
def strip (blocks : List (String × String)) : List (String × String) :=
  blocks.filter (fun b => !isInlineBinary b.1 b.2)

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
