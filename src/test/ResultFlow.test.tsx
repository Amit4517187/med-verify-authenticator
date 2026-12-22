import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ResultsPage from "../pages/ResultsPage";
import { LanguageProvider } from "../contexts/LanguageContext";

function renderResult(state: Record<string, unknown>) {
  return render(<MemoryRouter initialEntries={[{ pathname: "/results", state }]}>
    <LanguageProvider><ResultsPage /></LanguageProvider>
  </MemoryRouter>);
}

describe("lookup results", () => {
  it("shows returned evidence and hides ledger availability", () => {
    renderResult({ status: "verified_database", drug_name: "Sample Med",
      message: "Matched by name.", traceability_status: "Unavailable",
      evidence: { packaging_analysis: "Not Evaluated", regulatory_status: "Unavailable" } });
    expect(screen.getByRole("heading", { name: "Medicine name matched" })).toBeInTheDocument();
    expect(screen.getByText("Matched by name.")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Show Details"));
    expect(screen.getByText("Packaging Analysis").closest("li")).toHaveTextContent("Not Evaluated");
    expect(screen.queryByText(/Ledger:/)).toBeNull();
    expect(screen.queryByText("Low Risk")).toBeNull();
  });

  it("automatically checks live sources and replaces the instant result", async () => {
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn().mockReturnValue(new Promise<Response>(resolve => { finish = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      renderResult({ status: "catalogue_match", drug_name: "Example Tablet", verificationUrl: "/analyze" });
      expect(screen.getByRole("heading", { name: "Medicine name found" })).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("Checking live regulatory sources");
      expect(screen.queryByRole("button", { name: "Run full live verification" })).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1].body.get("medicineName")).toBe("Example Tablet");
      finish(new Response(JSON.stringify({ status: "verified_database", drug_name: "Example Tablet",
        message: "Live match complete.", traceability_id: "internal-id", traceability_status: "Recorded" })));
      expect(await screen.findByRole("heading", { name: "Medicine name matched" })).toBeInTheDocument();
      expect(screen.queryByText(/internal-id|Ledger:/)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the local result when automatic live checks fail", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Connection failed")));
    try {
      renderResult({ status: "catalogue_match", drug_name: "Example Tablet", verificationUrl: "/analyze" });
      expect(await screen.findByRole("alert")).toHaveTextContent("Connection failed");
      expect(screen.getByRole("heading", { name: "Medicine name found" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Retry live checks" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows inline usage and its source for the Astikof result", () => {
    renderResult({ status: "verified_database", drug_name: "Astikof T Syrup", composition: "Ambroxol + Guaifenesin",
      usage_description: "Used for cough with excess mucus.", usage_source: "Product information",
      usage_source_url: "https://www.truemeds.in/medicine/example" });
    expect(screen.getByText("What it is used for:")).toBeInTheDocument();
    expect(screen.getByText("Used for cough with excess mucus.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Product information" })).toBeInTheDocument();
  });

  it("shows separate ingredient label sources and catalogue classification", () => {
    renderResult({ status: "catalogue_match", drug_name: "Example Tablet", composition: "A + B",
      therapeutic_class: "antibiotic", usage_description: "Ingredient information only; combined uses unconfirmed.",
      usage_source: "Individual oral medicine labels (DailyMed)",
      usage_sources: [{ name: "Ingredient A", url: "https://dailymed.nlm.nih.gov/example" }] });
    expect(screen.getByText("Therapeutic class (catalogue): antibiotic")).toBeInTheDocument();
    expect(screen.getByText(/combined uses unconfirmed/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ingredient A label" })).toBeInTheDocument();
  });

  it("shows an ingredient preview while looking up the full formulation", async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise<Response>(resolve => { finish = resolve; })));
    try {
      renderResult({ status: "catalogue_match", drug_name: "Example Tablet", composition: "A + B",
        usage_description: "Ingredient information only.", usage_source: "DailyMed", usage_pending: true });
      expect(screen.getByText("Ingredient information only.")).toBeInTheDocument();
      finish(new Response(JSON.stringify({ status: "available", usage_description: "Full formulation indication.",
        usage_source: "Published label", usage_source_url: "https://dailymed.nlm.nih.gov/example" })));
      expect(await screen.findByText("Full formulation indication.")).toBeInTheDocument();
      expect(screen.queryByText("Ingredient information only.")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("loads sourced uses without delaying the medicine identity result", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "available",
      usage_description: "Relieves minor pain.", usage_source: "Published label",
      usage_source_url: "https://dailymed.nlm.nih.gov/" })));
    vi.stubGlobal("fetch", fetchMock);
    try {
      renderResult({ status: "catalogue_match", drug_name: "Example Tablet", composition: "Example ingredient" });
      expect(screen.getByRole("heading", { name: "Medicine name found" })).toBeInTheDocument();
      expect(await screen.findByText("Relieves minor pain.")).toBeInTheDocument();
      expect(fetchMock.mock.calls[0][0]).toMatch(/\/medicine-usage$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([["not_found", "Barcode not found"], ["unavailable", "Lookup unavailable"],
    ["new_status", "🔍 We could not confirm this medicine"]])("renders %s without a positive match", (status, title) => {
    renderResult({ status, message: "Check could not confirm the identifier." });
    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.queryByText("Download lookup report")).toBeNull();
  });

  it.each([["unavailable", "Batch lookup unavailable"], ["error", "Batch lookup failed"],
    ["not_found", "Batch not found"], ["caution", "Lab failure alert"], ["recalled", "Recalled batch"]])(
    "shows the %s batch outcome alongside barcode evidence", (status, title) => {
      renderResult({ status: "verified_barcode", drug_name: "Sample Med", encoded_expiry: "271231",
        batchVerification: { status, batch_number: "A01", message: "Batch details." } });
      expect(screen.getAllByText(title).length).toBeGreaterThan(0);
      expect(screen.getByText("Scanned expiry (YYMMDD): 271231")).toBeInTheDocument();
      expect(screen.getByText("A01")).toBeInTheDocument();
    });

  it("blocks cross-origin verificationUrl and usageUrl overrides", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "not_found" })));
    vi.stubGlobal("fetch", fetchMock);
    try {
      renderResult({
        status: "catalogue_match",
        drug_name: "Example Tablet",
        composition: "Example ingredient",
        verificationUrl: "https://evil.example/analyze",
        usageUrl: "https://evil.example/usage",
      });
      expect(await screen.findByRole("alert")).toHaveTextContent("Blocked untrusted verification URL.");
      for (const call of fetchMock.mock.calls) {
        expect(String(call[0])).not.toContain("evil.example");
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
