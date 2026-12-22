import { useState, useRef, useEffect } from "react";
import { Link, useLocation, Navigate, useNavigate } from "react-router-dom";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  ShieldCheck, ShieldAlert, ShieldX, AlertTriangle, MapPin, ChevronRight, HelpCircle,
  Pill, FlaskConical, Scan, FileText, Users, CheckCircle2, Package, CalendarClock, Factory,
  Search, Building2, Star, Loader2, Download, Plus, Archive, Fingerprint
} from "lucide-react";
import jsPDF from "jspdf";
import html2canvas from "html2canvas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { ScrollReveal } from "../components/animations/ScrollReveal";

interface BatchVerification {
  status: string;
  drug_name?: string;
  unavailable_sources?: string[];
  source?: string;
  source_url?: string;
  batch_number?: string;
  manufacturer?: string;
  manufacture_date?: string;
  expiry_date?: string;
  distribution_states?: string;
  recall_status?: string;
  message?: string;
}

interface ResultState {
  status: string;
  search_name?: string;
  verificationUrl?: string;
  usageUrl?: string;
  candidates?: { name: string; composition: string; manufacturer: string; therapeutic_class?: string }[];
  drug_name?: string;
  drugName?: string;
  source?: string;
  scan_notice?: string;
  labeler?: string;
  label_url?: string;
  source_url?: string;
  candidate_name?: string;
  barcode_status?: string;
  printed_details?: Record<string, string>;
  gtin?: string;
  batch_number?: string;
  encoded_expiry?: string;
  unavailable_sources?: string[];
  traceability_status?: string;
  composition?: string;
  therapeutic_class?: string;
  manufacturer?: string;
  usage_description?: string | { en: string; hi?: string };
  usage_source?: string;
  usage_source_url?: string;
  usage_sources?: { name: string; url: string }[];
  usage_method?: string;
  usage_language?: string;
  usage_pending?: boolean;
  traceability_id?: string;
  visual_anomaly_detected?: boolean;
  message: string;
  evidence?: {
    medicine_identified?: string;
    database_match: string;
    regulatory_status: string;
    packaging_analysis: string;
    barcode_match: string;
    ocr_confidence?: string;
    visual_score?: number;
    print_quality?: string;
  };
  recommendation: string;
  community_flagged?: boolean;
  community_report_count?: number;
  batchVerification?: BatchVerification | null;
}

function normalizeApiBase(raw: string): string {
  let base = raw.trim();
  if (base.includes("huggingface.co/spaces/")) {
    const parts = base.split("huggingface.co/spaces/")[1].split("/");
    if (parts.length >= 2) {
      base = `https://${parts[0].toLowerCase()}-${parts[1].toLowerCase()}.hf.space`;
    }
  }
  return base.replace(/\/$/, "");
}

function resolveTrustedApiUrl(candidate?: string): string | null {
  const trimmed = candidate?.trim();
  if (!trimmed) return null;
  try {
    const configured = normalizeApiBase(import.meta.env.VITE_API_URL || "");
    const configuredOrigin = configured
      ? new URL(configured, window.location.origin).origin
      : null;
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const allowedOrigin = parsed.origin === window.location.origin || (configuredOrigin !== null && parsed.origin === configuredOrigin);
    if (!allowedOrigin) return null;
    return trimmed.startsWith("/") && !trimmed.startsWith("//") ? trimmed : parsed.toString();
  } catch {
    return null;
  }
}

const ResultsPage = () => {
  const { lang, t } = useLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const [liveRetry, setLiveRetry] = useState(0);
  const [liveError, setLiveError] = useState("");
  const state = location.state as ResultState | null;
  const trustedVerificationUrl = resolveTrustedApiUrl(state?.verificationUrl);
  const trustedUsageUrl = resolveTrustedApiUrl(state?.usageUrl);

  const liveName = state?.status === "catalogue_candidates" ? undefined :
    state?.drug_name || state?.drugName || state?.search_name;
  const liveRequest = useRef<{ key: string; promise: Promise<ResultState> }>();
  useEffect(() => {
    if (!state?.verificationUrl || !liveName) return;
    if (!trustedVerificationUrl) {
      setLiveError("Blocked untrusted verification URL.");
      return;
    }
    const key = JSON.stringify([location.key, trustedVerificationUrl, liveName, liveRetry]);
    let active = true;
    setLiveError("");
    if (liveRequest.current?.key !== key) {
      const form = new FormData();
      form.append("medicineName", liveName);
      form.append("lang", lang);
      const promise = fetch(trustedVerificationUrl, { method: "POST", body: form }).then(async response => {
        const result: ResultState = await response.json();
        if (!response.ok || result.status === "unavailable" || result.status === "error" || !result.status) {
          throw new Error(result.message || "Live verification unavailable.");
        }
        return result;
      });
      liveRequest.current = { key, promise };
    }
    liveRequest.current.promise.then(result => {
      if (!active) return;
      if (state.status === "catalogue_match" && result.status === "unable_to_verify") {
        setLiveError(result.message || "Live sources could not confirm the local match.");
        return;
      }
      const identityText = (value?: string) => value?.toLowerCase().replace(/\s+/g, "");
      const sameIdentity = result.drug_name && identityText(result.drug_name) === identityText(state.drug_name)
        && identityText(result.composition) === identityText(state.composition);
      if (sameIdentity) {
        result.therapeutic_class ||= state.therapeutic_class;
        if (!result.usage_description && state.usage_description && state.usage_source) {
          result.usage_description = state.usage_description;
          result.usage_source = state.usage_source;
          result.usage_source_url = state.usage_source_url;
          result.usage_sources = state.usage_sources;
          result.usage_method = state.usage_method;
          result.usage_language = state.usage_language;
          result.usage_pending = state.usage_pending;
        }
      }
      const { verificationUrl: _v, usageUrl: _u, ...safeResult } = result;
      navigate("/results", { replace: true, state: { ...safeResult, usageUrl: trustedVerificationUrl } });
    }).catch(error => {
      if (active) setLiveError(error instanceof Error ? error.message : "Live verification unavailable.");
    });
    return () => { active = false; };
  }, [state, trustedVerificationUrl, liveName, location.key, liveRetry, lang, navigate]);

  const [usageInfo, setUsageInfo] = useState<{ key?: string; description?: string; source?: string; url?: string; sources?: { name: string; url: string }[]; method?: string; loading?: boolean; error?: string }>({});
  const usageName = state?.drug_name || state?.drugName;
  const usageComposition = state?.composition;
  const canShowUsage = !!usageName && !!usageComposition && ["catalogue_match", "verified_database", "verified_barcode", "verified_global", "published_reference", "offline_match"].includes(state?.status);
  const inlineUsage = typeof state?.usage_description === "string" ? state.usage_description :
    state?.usage_description?.[lang] || state?.usage_description?.en;
  const usageKey = JSON.stringify([usageName, usageComposition, lang]);
  const currentUsage = usageInfo.key === usageKey ? usageInfo : {};
  const hasInlineUsage = (!state?.usage_language || state.usage_language === lang || state.usage_pending) && !!inlineUsage && !!(state?.usage_source || state?.usage_sources?.length) && !["unknown", "medicine", "information not available.", "used for patient health management.", "information restricted in offline mode."].includes(inlineUsage.trim().toLowerCase());
  const inlineComplete = hasInlineUsage && !state?.usage_pending;
  const preferInlineUsage = hasInlineUsage && (inlineComplete || !currentUsage.description);
  const usageBase = normalizeApiBase(
    trustedUsageUrl || trustedVerificationUrl || import.meta.env.VITE_API_URL || ""
  ).replace(/\/analyze$/, "");
  useEffect(() => {
    if (!canShowUsage || inlineComplete) {
      setUsageInfo({});
      return;
    }
    const controller = new AbortController();
    setUsageInfo({ key: usageKey, loading: true });
    fetch(`${usageBase}/medicine-usage`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
      body: JSON.stringify({ medicineName: usageName, composition: usageComposition, lang }),
    }).then(async response => {
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && data.status === "available" && data.usage_description && (data.usage_source || data.usage_sources?.length)) {
        setUsageInfo({ key: usageKey, description: data.usage_description, source: data.usage_source, url: data.usage_source_url, sources: data.usage_sources, method: data.usage_method });
      } else {
        setUsageInfo({ key: usageKey, error: data.message || "Medicine usage information is unavailable." });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setUsageInfo({ key: usageKey, error: "Medicine usage information is temporarily unavailable." });
    });
    return () => controller.abort();
  }, [canShowUsage, inlineComplete, usageName, usageComposition, lang, usageKey, usageBase]);

  const [reported, setReported] = useState(false);
  const [reportError, setReportError] = useState(false);
  const [reporting, setReporting] = useState(false);

  // Phase 5 Polish: PDF & Cabinet state
  const certificateRef = useRef<HTMLDivElement>(null);
  const [downloadingPDF, setDownloadingPDF] = useState(false);
  const [addedToCabinet, setAddedToCabinet] = useState(false);
  const [showEvidence, setShowEvidence] = useState(false);

  const downloadPDF = async () => {
    if (!certificateRef.current) return;
    try {
      setDownloadingPDF(true);
      const canvas = await html2canvas(certificateRef.current, { 
        scale: 2, 
        useCORS: true,
        backgroundColor: "#ffffff",
        logging: false
      });
      
      // Use JPEG with 0.75 quality to drastically reduce file size (from 10MB+ to ~300KB)
      const imgData = canvas.toDataURL("image/jpeg", 0.75);
      const pdf = new jsPDF("p", "mm", "a4");
      
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfPageHeight = pdf.internal.pageSize.getHeight();
      
      // Calculate dimensions with 10mm margins
      const margin = 10;
      const contentWidth = pdfWidth - (2 * margin);
      const contentHeight = (canvas.height * contentWidth) / canvas.width;
      
      // Logic to prevent cutting off: if content is too tall, scale it to fit the page
      let finalWidth = contentWidth;
      let finalHeight = contentHeight;
      const maxAllowedHeight = pdfPageHeight - 30; // 30mm reserved for margins and footer
      
      if (contentHeight > maxAllowedHeight) {
        finalHeight = maxAllowedHeight;
        finalWidth = (canvas.width * finalHeight) / canvas.height;
      }
      
      // Center the image horizontally
      const xOffset = (pdfWidth - finalWidth) / 2;
      
      pdf.addImage(imgData, "JPEG", xOffset, margin, finalWidth, finalHeight);
      
      // Footer text - cleaner and more professional
      pdf.setFontSize(8);
      pdf.setTextColor(160);
      const footerY = pdfPageHeight - 10;
      pdf.text(`MedVerify lookup report - Generated on ${new Date().toLocaleDateString()}`, margin, footerY);
      pdf.text(`Page 1/1`, pdfWidth - margin, footerY, { align: "right" });
      
      pdf.save(`MedVerify_Report_${drugName.replace(/\s+/g, "_")}.pdf`);
    } catch (err) {
      console.error("PDF generation failed", err);
    } finally {
      setDownloadingPDF(false);
    }
  };

  const addToCabinet = () => {
    try {
      const cabinet = JSON.parse(localStorage.getItem("medverify_cabinet") || "[]");
      const newMed = {
        id: Date.now().toString(),
        name: drugName,
        composition,
        addedAt: new Date().toISOString(),
        expirySource: batchVerification?.expiry_date ? "batch_registry" : null,
        expiryDate: batchVerification?.expiry_date && batchVerification.expiry_date !== "N/A" 
            ? batchVerification.expiry_date 
            : null
      };
      cabinet.push(newMed);
      localStorage.setItem("medverify_cabinet", JSON.stringify(cabinet));
      setAddedToCabinet(true);
    } catch {
      // Fail silently
    }
  };

  // Phase 5: Verified Pharmacy Search State
  const [showPharmacySearch, setShowPharmacySearch] = useState(false);
  const [pincode, setPincode] = useState("");
  const [pharmacies, setPharmacies] = useState<{ pharmacy_name: string; license_number: string; address: string; pincode: string; rating?: number }[]>([]);
  const [loadingPharmacies, setLoadingPharmacies] = useState(false);
  const [pharmacySearched, setPharmacySearched] = useState(false);

  const [pharmacyError, setPharmacyError] = useState(false);

  const fetchPharmacies = async () => {
    setLoadingPharmacies(true);
    setPharmacySearched(true);
    setPharmacyError(false);
    setPharmacies([]);
    try {
      const API_URL = import.meta.env.VITE_API_URL || "";
      const base = API_URL.replace(/\/analyze$/, "");
      const res = await fetch(`${base}/verified-pharmacies?pincode=${pincode}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setPharmacies(data.pharmacies || []);
    } catch {
      setPharmacyError(true);
    } finally {
      setLoadingPharmacies(false);
    }
  };

  if (!state) return <Navigate to="/scan" replace />;
  const { 
    status, 
    drug_name, 
    drugName: stateDrugName, // Catch camelCase just in case
    composition, 
    manufacturer, 
    usage_description, 
    message, 
    community_flagged: communityFlagged, 
    community_report_count: communityReportCount, 
    batchVerification 
  } = state;

  const selectMedicine = (candidate: NonNullable<ResultState["candidates"]>[number]) => {
    navigate("/results", { replace: true, state: {
      ...state, status: "catalogue_match", drug_name: candidate.name,
      composition: candidate.composition, manufacturer: candidate.manufacturer, therapeutic_class: candidate.therapeutic_class,
      candidates: undefined, search_name: candidate.name,
      message: "Medicine name matched the local catalogue.",
      evidence: { ...state.evidence, medicine_identified: "Name match" },
    } });
  };

  const drugName = drug_name || stateDrugName || batchVerification?.drug_name || "";
  const batchLabels: Record<string, string> = {
    verified: "Batch registry match", recalled: "Recalled batch", caution: "Lab failure alert", alert: "Medical alert",
    possible_recall: "Possible recall", not_found: "Batch not found", unavailable: "Batch lookup unavailable",
    error: "Batch lookup failed", ambiguous: "Multiple batch matches",
  };

  const getTranslatedValue = (val: string) => {
    const map: Record<string, Parameters<typeof t>[0]> = {
      "Yes": "evidenceYes",
      "No": "evidenceNo",
      "MedVerify Registry": "evidenceMedverifyRegistry",
      "OpenFDA Registry": "evidenceOpenfdaRegistry",
      "NIH RxNorm (Global)": "evidenceNihRegistry",
      "Recalled/Banned": "evidenceRecalledBanned",
      "Safe": "evidenceSafe",
      "Flagged": "evidenceFlagged",
      "Matches": "evidenceMatches",
      "Not Provided": "evidenceNotProvided",
      "Invalid": "evidenceInvalid",
      "High": "evidenceHigh",
      "Medium": "evidenceMedium",
      "Low": "evidenceLow",
      "N/A": "evidenceNA",
      "Always purchase from a licensed pharmacy.": "recLicensedPharmacy",
      "DO NOT USE. Please report this to CDSCO.": "recDoNotUse",
      "Packaging appears suspicious. Verify with a pharmacist.": "recSuspicious",
      "Medicine recognized globally, but always buy from a licensed Indian pharmacy.": "recGlobal"
    };
    return map[val] ? t(map[val]) : val || "Not Evaluated";
  };

  const displayUsageDesc = preferInlineUsage ? inlineUsage : currentUsage.description;
  const usageSource = preferInlineUsage ? state.usage_source : currentUsage.source;
  const usageSourceUrl = preferInlineUsage ? state.usage_source_url : currentUsage.url;
  const usageMethod = preferInlineUsage ? state.usage_method : currentUsage.method;
  const usageSources = preferInlineUsage ? state.usage_sources : currentUsage.sources;

  if (status === "error") {
    return (
      <div className="min-h-screen bg-background py-8 md:py-16">
        <ScrollReveal>
          <div className="container mx-auto max-w-2xl px-4">
            <Alert variant="destructive" className="mt-6">
              <AlertTriangle className="h-5 w-5" />
              <AlertTitle>Analysis Error</AlertTitle>
              <AlertDescription className="text-sm">{message}</AlertDescription>
            </Alert>
            <Link to="/scan" className="mt-6 block">
              <Button variant="default" size="lg" className="w-full gap-2">
                <Scan className="h-5 w-5" />
                {t("scanAnother")}
              </Button>
            </Link>
          </div>
        </ScrollReveal>
      </div>
    );
  }

  const configMap: Record<string, {
    Icon: React.ElementType;
    title: string;
    desc: string;
    bgClass: string;
    textClass: string;
    borderClass: string;
    badgeBg: string;
    safetyLabel: string;
    safetyEmoji: string;
    actionMessage: string;
  }> = {
    verified_database: {
      Icon: ShieldCheck,
      title: t("verifiedDbTitle") || "Database Verified",
      desc: t("verifiedDbDesc") || "This medicine is found in the authorized national registry.",
      bgClass: "bg-primary/8",
      textClass: "text-primary",
      borderClass: "border-primary/30",
      badgeBg: "bg-primary/10",
      safetyEmoji: "✅",
      safetyLabel: t("verifiedDbSafetyLabel") || "Official Match",
      actionMessage: t("verifiedDbAction") || "Authorized Registry",
    },
    verified_barcode: {
      Icon: ShieldCheck,
      title: t("verifiedBarcodeTitle") || "Barcode Verified",
      desc: t("verifiedBarcodeDesc") || "The barcode matches an entry in the global pharmacy database.",
      bgClass: "bg-primary/8",
      textClass: "text-primary",
      borderClass: "border-primary/30",
      badgeBg: "bg-primary/10",
      safetyEmoji: "✅",
      safetyLabel: t("verifiedBarcodeSafetyLabel") || "Valid ID",
      actionMessage: t("verifiedBarcodeAction") || "Barcode Match",
    },
    verified_global: {
      Icon: ShieldCheck,
      title: t("verifiedGlobalTitle") || "Globally Recognized",
      desc: t("verifiedGlobalDesc") || "This medicine's active ingredients are recognized in global registries.",
      bgClass: "bg-blue-500/8",
      textClass: "text-blue-600",
      borderClass: "border-blue-500/30",
      badgeBg: "bg-blue-500/10",
      safetyEmoji: "✅",
      safetyLabel: t("verifiedGlobalSafetyLabel") || "Global Match",
      actionMessage: t("verifiedGlobalAction") || "NIH RxNorm Verified",
    },
    caution: {
      Icon: ShieldAlert,
      title: t("cautionTitle") || "Quality Warning",
      desc: t("cautionDesc") || "This medicine has a recent laboratory failure alert.",
      bgClass: "bg-warning/8",
      textClass: "text-warning",
      borderClass: "border-warning/30",
      badgeBg: "bg-warning/10",
      safetyEmoji: "⚠️",
      safetyLabel: t("cautionSafetyLabel") || "Warning",
      actionMessage: t("cautionAction") || "Check Batch",
    },
    danger: {
      Icon: ShieldX,
      title: t("dangerTitle") || "Regulatory Alert",
      desc: t("dangerDesc") || "This formulation matches a substance flagged by regulatory authorities.",
      bgClass: "bg-destructive/8",
      textClass: "text-destructive",
      borderClass: "border-destructive/30",
      badgeBg: "bg-destructive/10",
      safetyEmoji: "🚫",
      safetyLabel: t("dangerSafetyLabel") || "Prohibited",
      actionMessage: t("dangerAction") || "Do Not Use",
    },
    unable_to_verify: {
      Icon: HelpCircle,
      title: t("unableTitle") || "Unknown Status",
      desc: t("unableDesc") || "This medicine could not be matched against our current registries.",
      bgClass: "bg-slate-500/8",
      textClass: "text-slate-600",
      borderClass: "border-slate-500/30",
      badgeBg: "bg-slate-500/10",
      safetyEmoji: "🔍",
      safetyLabel: t("unableSafetyLabel") || "Inconclusive",
      actionMessage: t("unableAction") || "Verify Manually",
    },
  };

  const batchAlert = ["recalled", "caution", "alert", "possible_recall"].includes(batchVerification?.status);
  const labels: Record<string, string> = {
    catalogue_match: "Medicine name found",
    catalogue_candidates: "Matching medicine names",
    catalogue_not_found: "Name not in local catalogue",
    published_reference: "Historical product reference",
    candidate_match: "Possible barcode product match",
    label_link: "Medicine information QR",
    offline_match: lang === "hi" ? "ऑफ़लाइन सूची में नाम मिला" : "Offline catalogue match",
    unavailable: lang === "hi" ? "जाँच उपलब्ध नहीं है" : "Lookup unavailable",
    not_found: lang === "hi" ? "बारकोड नहीं मिला" : "Barcode not found",
    batch_only: batchLabels[batchVerification?.status] || "Batch lookup",
  };
  const alertStyle = batchVerification?.status === "recalled" || status === "danger" ? "danger" : "caution";
  const config = configMap[batchAlert ? alertStyle : status] || configMap.unable_to_verify;
  const title = batchAlert && status !== "danger" ? batchLabels[batchVerification.status] :
    state.source === "NIH DailyMed" ? "Published medicine label matched" : labels[status] || config.title;

  return (
    <div className="min-h-screen bg-background py-6 md:py-16">
      <div className="container mx-auto max-w-2xl px-4">
        <p className="text-center text-xs font-semibold uppercase tracking-widest text-muted-foreground sm:text-sm">
          {t("results")}
        </p>

        {/* Main result card */}
        <div ref={certificateRef} className="bg-background pb-2">
          <ScrollReveal duration={0.6}>
          <Card className={`mt-5 overflow-hidden border-2 shadow-md ${config.borderClass}`}>
            <div className={`flex flex-col items-center gap-4 p-6 sm:p-8 ${config.bgClass}`}>
              <div className="relative">
                <config.Icon className={`h-16 w-16 sm:h-20 sm:w-20 ${config.textClass}`} strokeWidth={1.5} />
                {status === "safe" && (
                  <div className="absolute inset-0 animate-pulse-ring rounded-full border-2 border-primary/30" />
                )}
              </div>
              <div className="text-center">
                <h1 className={`font-display text-2xl font-extrabold sm:text-3xl ${config.textClass}`}>
                  {title}
                </h1>
                <p className="mt-2 text-sm font-medium text-muted-foreground">{drugName}</p>
              </div>
            </div>
            <CardContent className="px-4 py-4 sm:p-6">
              {state.unavailable_sources?.length > 0 && <p>Unavailable: {state.unavailable_sources.join(", ")}</p>}
              {state.scan_notice && <p>{state.scan_notice}</p>}
              {state.printed_details && Object.keys(state.printed_details).length > 0 && (
                <section className="my-3 rounded-md bg-muted p-3 text-sm">
                  <h2 className="font-semibold">Detected label details (unconfirmed)</h2>
                  {Object.entries(state.printed_details).map(([key, value]) => (
                    <p key={key}>{key.replace(/^printed_/, "").replace(/_/g, " ")}: {value}</p>
                  ))}
                </section>
              )}
              {state.gtin && <p>GTIN: {state.gtin}</p>}
              {state.batch_number && <p>Scanned lot: {state.batch_number}</p>}
              {state.encoded_expiry && <p>Scanned expiry (YYMMDD): {state.encoded_expiry}</p>}
              {state.source && <p>Source: {state.source}</p>}
              {state.labeler && <p>Published company: {state.labeler}</p>}
              {state.source_url?.startsWith("https://delhihighcourt.nic.in/") && (
                <a className="underline text-primary" href={state.source_url} target="_blank" rel="noreferrer">View historical product reference</a>
              )}
              {state.label_url && (state.label_url.startsWith("https://labeling.pfizer.com/") || state.label_url.startsWith("https://di.akums.in/")) && (
                <p><a className="underline text-primary" href={state.label_url} target="_blank" rel="noreferrer">Open manufacturer information leaflet</a></p>
              )}
              {state.candidate_name && <p>Possible name: {state.candidate_name}</p>}
              {state.candidate_name && state.source_url && ["https://www.apollopharmacy.in/", "https://www.pmbjkmakkalmarunthagam.in/", "https://huggingface.co/datasets/PackSense/"].some(prefix => state.source_url.startsWith(prefix)) && (
                <a className="underline text-primary" href={state.source_url} target="_blank" rel="noreferrer">View the unconfirmed barcode reference</a>
              )}
              {state.gtin && (status === "not_found" || status === "unavailable" || status === "candidate_match" || state.barcode_status === "not_found" || state.barcode_status === "unavailable") && (
                <p><a className="underline text-primary" href="https://www.gs1india.org/services/gtin-validation" target="_blank" rel="noreferrer">Check this GTIN using GS1 India's public validation form</a></p>
              )}
              <p className="text-center text-sm text-muted-foreground">{message || batchVerification?.message || config.desc}</p>
              {state.verificationUrl && (
                <div className="mt-4 space-y-3">
                  {status === "catalogue_candidates" && state.candidates?.map((candidate, index) => (
                    <div key={index} className="rounded-md border p-3 text-sm">
                      <p className="font-semibold">{candidate.name}</p>
                      <p>{candidate.composition}</p>
                      <p className="text-muted-foreground">{candidate.manufacturer}</p>
                      <Button className="mt-2" variant="outline" size="sm"
                        onClick={() => selectMedicine(candidate)}>Select medicine</Button>
                    </div>
                  ))}
                  {status !== "catalogue_candidates" && !liveError && (
                    <p role="status" className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Checking live regulatory sources…
                    </p>
                  )}
                  {liveError && (
                    <>
                      <p role="alert" className="text-destructive">Live check incomplete. {liveError}</p>
                      <Button variant="outline" className="w-full" onClick={() => setLiveRetry(value => value + 1)}>Retry live checks</Button>
                    </>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </ScrollReveal>

        {/* Community Warning Banner */}
        {communityFlagged && (
          <ScrollReveal delay={0.15} duration={0.5}>
            <div className="mt-4 flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4">
              <Users className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
              <div>
                <p className="text-sm font-bold text-warning">Community Warning</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {communityReportCount} users near you have flagged this medicine as suspicious. Verify with a licensed pharmacist before use.
                </p>
              </div>
            </div>
          </ScrollReveal>
        )}

        {/* Analysis data */}
        {status !== "batch_only" && <ScrollReveal delay={0.2} duration={0.6}>
          <Card className="mt-5 border-border/60 shadow-sm">
            <CardHeader className="px-4 pb-2 pt-4 sm:px-6 sm:pt-6">
              <CardTitle className="font-display text-base sm:text-lg">{t("aboutThisMedicine")}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 px-4 pb-4 pt-0 sm:gap-4 sm:px-6 sm:pb-6">
              {/* Drug Name */}
              <div className="flex items-start gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 sm:h-9 sm:w-9">
                  <Pill className="h-4 w-4 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-lg font-bold text-foreground break-words leading-tight">
                    {drugName}
                  </h3>
                  {manufacturer && manufacturer !== "N/A" && manufacturer !== "Unknown" && (
                    <div className="mt-1 flex items-center gap-1">
                      <Factory className="h-3.5 w-3.5 text-primary/60" />
                      <p className="text-xs font-medium text-muted-foreground italic">by {manufacturer}</p>
                    </div>
                  )}
                </div>
              </div>

              <Separator />

              {/* Composition */}
              <div className="flex items-start gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 sm:h-9 sm:w-9">
                  <FlaskConical className="h-4 w-4 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-muted-foreground">{t("composition")}</p>
                  <p
                    className={`mt-0.5 text-sm font-medium break-words ${
                      status === "danger" ? "text-destructive" : "text-foreground"
                    }`}
                  >
                    {composition}
                  </p>
                  {state.therapeutic_class && (
                    <p className="mt-1 text-xs text-muted-foreground">Therapeutic class (catalogue): {state.therapeutic_class}</p>
                  )}
                  {canShowUsage && (
                    <div className="mt-2 rounded-md bg-muted/50 p-2.5 border border-border/50">
                      <p className="text-xs font-semibold text-primary mb-0.5 mt-0">{t("whatUsedFor")}</p>
                      <p className="text-xs text-muted-foreground leading-relaxed" aria-live="polite">
                        {displayUsageDesc || ((!currentUsage.key || currentUsage.loading) ? "Looking up published medicine information…" : currentUsage.error || "Medicine usage information is unavailable.")}
                      </p>
                      {state.usage_pending && currentUsage.loading && (
                        <p className="mt-1 text-[11px] text-muted-foreground" role="status">Checking for information about the complete formulation…</p>
                      )}
                      {!!usageSources?.length && (
                        <ul className="mt-1 space-y-1 text-[11px] text-muted-foreground">
                          {usageSources.filter(source => source.url.startsWith("https://")).map(source => (
                            <li key={source.url}><a className="underline" href={source.url} target="_blank" rel="noreferrer">{source.name} label</a></li>
                          ))}
                        </ul>
                      )}
                      {usageSource && (
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {usageSourceUrl?.startsWith("https://") ? (
                            <a className="underline" href={usageSourceUrl} target="_blank" rel="noreferrer">{usageSource}</a>
                          ) : usageSource}
                          {usageMethod ? ` · ${usageMethod}` : ""}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <Separator />

              {/* What should I do? */}
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg sm:h-9 sm:w-9 ${config.badgeBg}`}
                >
                  <span className="text-base leading-none">{config.safetyEmoji}</span>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-muted-foreground">{t("whatShouldIDo")}</p>
                  <p className={`mt-0.5 text-sm font-bold ${config.textClass}`}>
                    {batchAlert ? batchLabels[batchVerification.status] : config.safetyLabel}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                    {batchAlert ? batchVerification.message : config.actionMessage}
                  </p>
                </div>
              </div>

              <Separator />

              {/* Message / Evidence Breakdown */}
              {state?.evidence ? (
                <div className="flex flex-col gap-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 sm:h-9 sm:w-9">
                      <FileText className="h-4 w-4 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <button type="button"
                        aria-expanded={showEvidence}
                        className="w-full flex items-center justify-between cursor-pointer group select-none"
                        onClick={() => setShowEvidence(!showEvidence)}
                      >
                        <p className="text-xs font-medium text-muted-foreground group-hover:text-primary transition-colors">{t("evidenceBreakdown")}</p>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] text-primary font-bold uppercase tracking-wider">
                            {showEvidence ? "Hide Details" : "Show Details"}
                          </span>
                          <ChevronRight className={`h-3 w-3 text-primary transition-transform duration-200 ${showEvidence ? "rotate-90" : ""}`} />
                        </div>
                      </button>
                      
                      {showEvidence && (
                        <ul className="mt-2 space-y-1.5 text-sm text-foreground bg-muted/30 p-2.5 rounded-md border border-border/50 animate-in fade-in slide-in-from-top-1 duration-200">
                          <li className="flex justify-between items-center border-b border-border/40 pb-1">
                            <span className="text-muted-foreground text-xs">{t("medicineIdentified")}</span>
                            <span className="font-semibold text-xs">{getTranslatedValue(state.evidence.medicine_identified)}</span>
                          </li>
                          <li className="flex justify-between items-center border-b border-border/40 pb-1">
                            <span className="text-muted-foreground text-xs">{t("databaseMatch")}</span>
                            <span className="font-semibold text-xs">{getTranslatedValue(state.evidence.database_match)}</span>
                          </li>
                          <li className="flex justify-between items-center border-b border-border/40 pb-1">
                            <span className="text-muted-foreground text-xs">{t("regulatoryStatus")}</span>
                            <span className="font-semibold text-xs">{state.verificationUrl && status !== "catalogue_candidates" ? (liveError ? "Live check incomplete" : "Checking live sources…") : getTranslatedValue(state.evidence.regulatory_status)}</span>
                          </li>
                          <li className="flex justify-between items-center border-b border-border/40 pb-1">
                            <span className="text-muted-foreground text-xs">{t("packagingAnalysis")}</span>
                            <span className="font-semibold text-xs">{getTranslatedValue(state.evidence.packaging_analysis)}</span>
                          </li>
                          <li className="flex justify-between items-center border-b border-border/40 pb-1">
                            <span className="text-muted-foreground text-xs">{t("barcodeMatch")}</span>
                            <span className="font-semibold text-xs">{getTranslatedValue(state.evidence.barcode_match)}</span>
                          </li>
                          <li className="flex justify-between items-center">
                            <span className="text-muted-foreground text-xs">{t("ocrConfidence")}</span>
                            <span className="font-semibold text-xs">{getTranslatedValue(state.evidence.ocr_confidence)}</span>
                          </li>
                          {typeof state.evidence.visual_score === "number" && <li>Raw model output: {state.evidence.visual_score}</li>}
                        </ul>
                      )}
                    </div>
                  </div>
                  {state?.recommendation && (
                    <>
                      <Separator className="my-1" />
                      <div className="rounded-md bg-blue-50 dark:bg-blue-900/20 p-3 border border-blue-200 dark:border-blue-800">
                        <p className="text-xs font-bold text-blue-700 dark:text-blue-300 mb-1">{t("recommendation")}</p>
                        <p className="text-xs text-blue-800 dark:text-blue-200 leading-relaxed font-medium">{getTranslatedValue(state.recommendation)}</p>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 sm:h-9 sm:w-9">
                    <FileText className="h-4 w-4 text-primary" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-muted-foreground">Threat Matrix Analysis</p>
                    <p className="mt-0.5 text-sm text-foreground whitespace-pre-line break-words leading-relaxed">
                      {message}
                    </p>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </ScrollReveal>}

        {/* Phase 4: Batch Verification Card */}
        {batchVerification && (
          <ScrollReveal delay={0.35}>
            <Card className={`mt-4 border-2 ${
              batchVerification.status === "recalled"
                ? "border-destructive/60 bg-destructive/5"
                : batchVerification.status === "verified"
                ? "border-primary/40 bg-primary/5"
                : "border-border/60"
            }`}>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm font-bold">
                  <Package className={`h-4 w-4 ${
                    batchVerification.status === "recalled" ? "text-destructive" :
                    batchVerification.status === "verified" ? "text-primary" : "text-muted-foreground"
                  }`} />
                  {t("batchVerificationTitle")}
                  <span className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    batchVerification.status === "recalled" ? "bg-destructive text-destructive-foreground" :
                    batchVerification.status === "verified"  ? "bg-primary text-primary-foreground" :
                    "bg-muted text-muted-foreground"
                  }`}>
                    {batchLabels[batchVerification.status] || "Batch outcome unknown"}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 pt-0">
                <p className="text-xs text-muted-foreground leading-relaxed">{batchVerification.message}</p>
                {batchVerification.unavailable_sources?.length > 0 && <p>Unavailable: {batchVerification.unavailable_sources.join(", ")}</p>}
                {batchVerification.drug_name && <p>{batchVerification.drug_name}</p>}
                <Separator />
                <div className="grid grid-cols-2 gap-3 text-xs">
                  {batchVerification.batch_number && (
                    <div>
                      <p className="font-medium text-muted-foreground">Batch No.</p>
                      <p className="font-bold text-foreground">{batchVerification.batch_number}</p>
                    </div>
                  )}
                  {batchVerification.manufacturer && (
                    <div className="flex items-start gap-1">
                      <Factory className="h-3 w-3 mt-0.5 shrink-0 text-muted-foreground" />
                      <div>
                        <p className="font-medium text-muted-foreground">Manufacturer</p>
                        <p className="font-bold text-foreground">{batchVerification.manufacturer}</p>
                      </div>
                    </div>
                  )}
                  {batchVerification.manufacture_date && batchVerification.manufacture_date !== "N/A" && (
                    <div className="flex items-start gap-1">
                      <CalendarClock className="h-3 w-3 mt-0.5 shrink-0 text-muted-foreground" />
                      <div>
                        <p className="font-medium text-muted-foreground">Manufactured</p>
                        <p className="font-bold text-foreground">{batchVerification.manufacture_date}</p>
                      </div>
                    </div>
                  )}
                  {batchVerification.expiry_date && batchVerification.expiry_date !== "N/A" && (
                    <div>
                      <p className="font-medium text-muted-foreground">Expires</p>
                      <p className="font-bold text-foreground">{batchVerification.expiry_date}</p>
                    </div>
                  )}
                </div>
                {batchVerification.distribution_states && batchVerification.distribution_states !== "N/A" && (
                  <div className="flex items-start gap-2 rounded-lg bg-background/60 p-2">
                    <MapPin className="h-3 w-3 mt-0.5 shrink-0 text-primary" />
                    <div>
                      <p className="text-[10px] font-medium text-muted-foreground">Authorized Distribution</p>
                      <p className="text-xs font-semibold text-foreground">{batchVerification.distribution_states}</p>
                    </div>
                  </div>
                )}
                {batchVerification.source_url && (batchVerification.source_url.startsWith("https://cdsco.gov.in/") || batchVerification.source_url.startsWith("https://cdscoonline.gov.in/")) && (
                  <a href={batchVerification.source_url} target="_blank" rel="noreferrer" className="text-xs text-primary underline">View official CDSCO alert</a>
                )}
                {["unavailable", "not_found"].includes(batchVerification.status) && (
                  <a href="https://cdscoonline.gov.in/CDSCO/viewPublicNSQDrug" target="_blank" rel="noreferrer" className="text-xs text-primary underline">Search public CDSCO alerts</a>
                )}
                {batchVerification.source && (
                  <p className="text-[10px] text-muted-foreground text-right">Source: {batchVerification.source}</p>
                )}
              </CardContent>
            </Card>
          </ScrollReveal>
        )}
        </div>

        {/* Actions */}
        <ScrollReveal delay={0.4}>
          {/* Responsible Use Disclaimer */}
          <div className="mt-6 rounded-xl border border-border/60 bg-muted/30 p-4 space-y-2">
            <p className="text-xs font-bold text-foreground uppercase tracking-wide">{t("importantNotice")}</p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              <strong className="text-foreground">MedVerify</strong> — {t("disclaimerLine1")}
            </p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {t("disclaimerLine2")}
            </p>
            <ul className="space-y-1.5 text-xs text-muted-foreground list-none">
              <li className="flex items-start gap-2">
                <span className="text-destructive font-bold shrink-0 mt-0.5">1.</span>
                <span>
                  <a
                    href="https://cdsco.gov.in/opencms/opencms/en/consumer/consumer-complaint/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary font-semibold underline underline-offset-2 hover:opacity-80"
                  >
                    CDSCO
                  </a>
                  {" "}{t("disclaimerStep1").replace("CDSCO — ", "").replace("CDSCO — ", "")}
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-destructive font-bold shrink-0 mt-0.5">2.</span>
                <span>{t("disclaimerStep2")}</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-destructive font-bold shrink-0 mt-0.5">3.</span>
                <span>{t("disclaimerStep3")}</span>
              </li>
            </ul>
          </div>

          <div className="mt-4 grid gap-3">
            <Link to="/scan">
              <Button variant="default" size="lg" className="w-full gap-2 bg-primary hover:bg-primary/90">
                <Scan className="h-5 w-5" />
                {t("scanAnother")}
              </Button>
            </Link>
            <div className="grid grid-cols-1 gap-3 xs:grid-cols-2">
              {drugName && status !== "safe" && status !== "verified_global" && (
                <Button
                  variant="destructive"
                  size="lg"
                  className="w-full gap-2"
                  disabled={reported || reporting}
                  onClick={async () => {
                    setReporting(true);
                    try {
                      const API_URL = import.meta.env.VITE_API_URL || "";
                      const base = API_URL.replace(/\/analyze$/, "");
                      setReportError(false);
                      const response = await fetch(`${base}/report`, {
                        method: "POST",
                        headers: {
                          "Content-Type": "application/json",
                          // X-API-Key removed for security: backend now uses Domain-Lock (Origin header)
                        },
                        body: JSON.stringify({ medicine_name: drugName }),
                      });
                      if (!response.ok) throw new Error();
                      setReported(true);
                    } catch {
                      setReportError(true);
                    } finally {
                      setReporting(false);
                    }
                  }}
                >
                  {reported ? (
                    <><CheckCircle2 className="h-4 w-4" /> Report Submitted — Thank you!</>
                  ) : (
                    <><AlertTriangle className="h-4 w-4" /> {t("reportFake")}</>
                  )}
                </Button>
              )}
              
              {reportError && <p role="alert">Report could not be submitted.</p>}
              {!batchAlert && (status === "verified_global" || status === "verified_database" || status === "verified_barcode") && (
                <>
                  <Button
                    variant="outline"
                    size="lg"
                    className="gap-2 border-primary/30 text-primary hover:bg-primary/5"
                    disabled={addedToCabinet}
                    onClick={addToCabinet}
                  >
                    {addedToCabinet ? (
                      <><CheckCircle2 className="h-4 w-4 shrink-0" /> Saved to Cabinet</>
                    ) : (
                      <><Archive className="h-4 w-4 shrink-0" /> Add to Cabinet</>
                    )}
                  </Button>
                  <Button
                    variant="outline"
                    size="lg"
                    className="gap-2 border-primary/30 text-primary hover:bg-primary/5"
                    disabled={downloadingPDF}
                    onClick={downloadPDF}
                  >
                    {downloadingPDF ? (
                      <><Loader2 className="h-4 w-4 shrink-0 animate-spin" /> ...</>
                    ) : (
                      <><Download className="h-4 w-4 shrink-0" /> Download lookup report</>
                    )}
                  </Button>
                </>
              )}

              <Button
                variant={showPharmacySearch ? "default" : "outline"}
                size="lg"
                className={`gap-2 ${showPharmacySearch ? "bg-primary text-primary-foreground" : "border-primary/30 text-primary hover:bg-primary/5"} ${
                  status === "safe" ? "xs:col-span-2" : ""
                }`}
                onClick={() => setShowPharmacySearch(!showPharmacySearch)}
              >
                <MapPin className="h-4 w-4 shrink-0" />
                <span className="truncate">{showPharmacySearch ? "Close Pharmacy Search" : t("findPharmacy")}</span>
                {!showPharmacySearch && <ChevronRight className="ml-auto h-4 w-4 shrink-0" />}
              </Button>
            </div>
            
            {/* Phase 5: Pharmacy Search Section */}
            {showPharmacySearch && (
              <Card className="mt-2 border-primary/20 bg-primary/5">
                <CardContent className="p-4 space-y-4">
                  <div className="flex flex-col gap-2">
                    <p className="text-sm font-bold text-foreground">Find MedVerify Trusted Stockists</p>
                    <p className="text-xs text-muted-foreground">Search for authorized stockists in your area to ensure you receive only genuine, lab-tested medicines.</p>
                  </div>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input 
                        placeholder="Enter Pincode..." 
                        className="pl-9 h-10 border-primary/20"
                        value={pincode}
                        onChange={(e) => setPincode(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && fetchPharmacies()}
                      />
                    </div>
                    <Button onClick={fetchPharmacies} disabled={loadingPharmacies} className="h-10">
                      {loadingPharmacies ? <Loader2 className="h-4 w-4 animate-spin" /> : "Search"}
                    </Button>
                  </div>

                  {pharmacyError && <p role="alert">Pharmacy lookup unavailable.</p>}
                  {pharmacySearched && !pharmacyError && !loadingPharmacies && pharmacies.length === 0 && (
                    <div className="text-center py-6 bg-white/50 rounded-xl border border-dashed border-border/50">
                      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 mx-auto mb-3">
                        <MapPin className="h-6 w-6 text-slate-400" />
                      </div>
                      <p className="text-sm font-semibold text-foreground">No Certified Partners Found</p>
                      <p className="text-xs text-muted-foreground mt-1 px-4">
                        We haven't verified a stockist in {pincode || "this area"} yet. You can find nearby general pharmacies on Google Maps.
                      </p>
                      <Button 
                        variant="link" 
                        className="mt-2 text-primary font-bold gap-2"
                        onClick={() => window.open(`https://www.google.com/maps/search/pharmacy+near+${pincode || 'me'}`, '_blank')}
                      >
                        Find on Google Maps <ChevronRight className="h-4 w-4" />
                      </Button>
                    </div>
                  )}

                  {pharmacies.length > 0 && (
                    <div className="space-y-3 mt-4">
                      {pharmacies.map((pharmacy, idx) => (
                        <div key={idx} className="flex items-start gap-3 p-3 rounded-xl bg-white border border-primary/10 shadow-sm transition-all hover:border-primary/30">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                            <Building2 className="h-5 w-5" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex justify-between items-start">
                              <p className="text-sm font-bold text-foreground truncate">{pharmacy.pharmacy_name}</p>
                              {pharmacy.rating && (
                                <div className="flex items-center gap-1 bg-yellow-100 text-yellow-700 px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0">
                                  <Star className="h-3 w-3 fill-current" /> {pharmacy.rating}
                                </div>
                              )}
                            </div>
                            <p className="text-[10px] text-muted-foreground mt-0.5 font-medium">Lic: {pharmacy.license_number}</p>
                            <div className="flex items-start gap-1 mt-1.5">
                              <MapPin className="h-3 w-3 text-muted-foreground shrink-0 mt-0.5" />
                              <p className="text-xs text-muted-foreground leading-tight">{pharmacy.address}, {pharmacy.pincode}</p>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </ScrollReveal>
      </div>
    </div>
  );
};

export default ResultsPage;
