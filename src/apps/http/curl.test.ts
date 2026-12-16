import { describe, expect, it } from "vitest";
import { parseCurl } from "./curl";

describe("parseCurl heredoc", () => {
  const cmd = [
    "curl -s -X \\",
    " POST 'https://api.example.com/reg' \\",
    "  -H 'Content-Type: application/json' \\",
    " \\",
    "  -H \\",
    ' "requestId: T_$(date +%s)" \\',
    "  -d @- <<EOF",
    "{",
    '  "taxCode": "0109$(date +%s)1",',
    '  "fileData": "$PDF"',
    "}",
    "EOF",
  ].join("\n");

  it("lấy body từ heredoc khi -d @-", () => {
    const r = parseCurl(cmd)!;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("https://api.example.com/reg");
    expect(JSON.parse(r.body!)).toEqual({ taxCode: "0109{{$timestamp}}1", fileData: "$PDF" });
    expect(r.headers.find((h) => h.name === "requestId")?.value).toBe("T_{{$timestamp}}");
    expect(r.headers.filter((h) => h.name.toLowerCase() === "content-type")).toHaveLength(1);
  });

  it("delimiter có nháy thì giữ nguyên văn, <<- bỏ tab đầu dòng", () => {
    const r = parseCurl("curl https://x.io -d @- <<-'END'\n\t{\"t\":\"$(date +%s)\"}\n\tEND")!;
    expect(r.body).toBe('{"t":"$(date +%s)"}');
  });

  it("--json đặt Content-Type JSON", () => {
    const r = parseCurl(`curl https://x.io --json '{"a":1}'`)!;
    expect(r.method).toBe("POST");
    expect(r.body).toBe('{"a":1}');
    expect(r.headers.find((h) => h.name === "Content-Type")?.value).toBe("application/json");
  });
});
