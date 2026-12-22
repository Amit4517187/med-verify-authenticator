import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { Html5QrcodeSupportedFormats as Format } from "html5-qrcode";
import ScanPage from "../pages/ScanPage";
import { LanguageProvider } from "../contexts/LanguageContext";

const { start, stop, construct } = vi.hoisted(() => ({
  start: vi.fn(), stop: vi.fn(), construct: vi.fn(),
}));
vi.mock("html5-qrcode", async importOriginal => ({
  ...await importOriginal<typeof import("html5-qrcode")>(),
  Html5Qrcode: class {
    constructor(id: string, options: unknown) { construct(id, options); }
    isScanning = true;
    start = start;
    stop = stop;
  },
}));
vi.mock("@/utils/offlineSearch", () => ({
  isOfflineDbReady: () => false, isOfflineDbLoading: () => false, getOfflineSyncProgress: () => 0,
  getOfflineSyncError: () => "", searchMedicineOffline: vi.fn().mockResolvedValue(null),
}));
function Destination() {
  return <output>{JSON.stringify(useLocation().state)}</output>;
}
function scan() {
  return render(<MemoryRouter initialEntries={["/scan"]}><LanguageProvider><Routes>
    <Route path="/scan" element={<ScanPage />} /><Route path="/results" element={<Destination />} />
  </Routes></LanguageProvider></MemoryRouter>);
}
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  start.mockResolvedValue(undefined);
  stop.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("scan submission", () => {
  it("passes through GS1 control characters and uses the returned lot on partial outage", async () => {
    const raw = "]d2010890123456789010A01\x1d17271231";
    fetchMock.mockResolvedValueOnce(reply({ status: "unavailable", batch_number: "A01", encoded_expiry: "271231" }, 503))
      .mockResolvedValueOnce(reply({ status: "caution", message: "Lab failure alert" }));
    const { container } = scan();
    fireEvent.click(screen.getByTitle("Scan barcode with camera"));
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(construct.mock.calls[0][1].formatsToSupport).toEqual(expect.arrayContaining(
      [Format.EAN_13, Format.CODE_128, Format.UPC_A, Format.DATA_MATRIX, Format.QR_CODE]));
    act(() => start.mock.calls[0][2](raw, { result: { format: { formatName: "DATA_MATRIX" } } }));
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["photo"], "box.png", { type: "image/png" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify Medicine" }));
    await screen.findByRole("status");
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get("barcode")).toBe(raw);
    expect(form.get("barcode_format")).toBe("DATA_MATRIX");
    expect(form.get("image")).toBeInstanceOf(File);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).batch_number).toBe("A01");
    expect(screen.getByRole("status")).toHaveTextContent("Lab failure alert");
  });

  it("uses the instant catalogue for names without photo, barcode or batch", async () => {
    fetchMock.mockResolvedValueOnce(reply({ status: "catalogue_match", drug_name: "Dolo 650 Tablet",
      message: "Live check required" }));
    scan();
    fireEvent.change(screen.getByLabelText("Medicine Name"), { target: { value: "Dolo 650" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify Medicine" }));
    expect(await screen.findByRole("status")).toHaveTextContent("catalogue_match");
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/search-medicine$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("submits a batch alone and retains a service error", async () => {
    fetchMock.mockResolvedValueOnce(reply({ message: "Batch table missing", status: "unavailable" }, 503));
    scan();
    fireEvent.change(screen.getByLabelText("Batch Number"), { target: { value: "034A" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify Medicine" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Batch table missing");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/verify-batch$/);
  });
});
