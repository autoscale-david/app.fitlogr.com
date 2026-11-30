import { describe, expect, it } from "vitest";
import { errorText, isTransportFailure, multipartJpeg, multipartJpegs } from "./multipart";

describe("photo upload transport", () => {
  it("does not call a rejected file part an offline phone", () => {
    const built = new Error("Unsupported FormDataPart implementation");
    expect(isTransportFailure(built)).toBe(false);
    expect(errorText(built)).toBe("Unsupported FormDataPart implementation");
    expect(isTransportFailure(new TypeError("Network request failed"))).toBe(true);
  });

  it("puts the metadata and the jpeg bytes in one body", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const { body, contentType } = multipartJpeg({ local_date: "2026-11-29", upload_to_google_photos: false }, jpeg);
    const text = new TextDecoder().decode(body);
    expect(contentType).toContain("multipart/form-data; boundary=");
    expect(text).toContain('"local_date":"2026-11-29"');
    expect(text).toContain("filename=\"meal.jpg\"");
    expect(body.includes(0xff)).toBe(true);
    expect(body.includes(0xd8)).toBe(true);
    expect(text).toContain('name="image"');
  });

  it("puts several jpegs in images parts and keeps the single image field for one photo", () => {
    const first = new Uint8Array([0xff, 0xd8, 0x11, 0xd9]);
    const second = new Uint8Array([0xff, 0xd8, 0x22, 0xd9]);
    const grouped = multipartJpegs({ photos: [{ role: "new" }, { role: "context" }] }, [first, second]);
    const text = new TextDecoder().decode(grouped.body);
    expect(text.match(/name="images"/g)).toHaveLength(2);
    expect(text).not.toContain('name="image"');
    expect(grouped.body.includes(0x11)).toBe(true);
    expect(grouped.body.includes(0x22)).toBe(true);
  });
});
