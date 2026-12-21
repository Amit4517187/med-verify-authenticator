import { describe, it, expect } from "vitest";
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
  it("shows returned evidence and ledger availability", () => {
    renderResult({ status: "verified_database", drug_name: "Sample Med",
      message: "Matched by name.", traceability_status: "Unavailable",
      evidence: { packaging_analysis: "Not Evaluated", regulatory_status: "Unavailable" } });
    expect(screen.getByRole("heading", { name: "Medicine name matched" })).toBeInTheDocument();
    expect(screen.getByText("Matched by name.")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Show Details"));
    expect(screen.getByText("Packaging Analysis").closest("li")).toHaveTextContent("Not Evaluated");
    expect(screen.getByText("Ledger: Unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Low Risk")).toBeNull();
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
});
