import { useEffect, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import "./App.css";

const API_URL = (
  import.meta.env.VITE_API_URL || "http://localhost:3000"
).replace(/\/$/, "");

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

// Initialize Supabase only when configuration is available
const supabase =
  SUPABASE_URL && SUPABASE_ANON_KEY
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

export default function App() {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyError, setHistoryError] = useState("");

  // Load sent emails from Supabase
  useEffect(() => {
    if (!supabase) {
      setHistoryError("Supabase configuration is missing.");
      return;
    }

    let isMounted = true;

    const loadHistory = async () => {
      const { data, error } = await supabase
        .from("email_logs")
        .select("id, mail_id, subject, content, sent_status, created_at")
        .eq("sent_status", true)
        .order("created_at", { ascending: false });

      if (!isMounted) return;

      if (error) {
        console.error("History loading error:", error.message);
        setHistoryError(error.message);
      } else {
        setHistory(data || []);
        setHistoryError("");
      }
    };

    loadHistory();

    // Realtime listener for newly sent emails
    const channel = supabase
      .channel("email_logs_changes")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "email_logs",
        },
        (payload) => {
          const newEmail = payload.new;

          if (!newEmail.sent_status) return;

          setHistory((prev) => {
            const alreadyExists = prev.some(
              (row) => row.id === newEmail.id
            );

            if (alreadyExists) return prev;

            return [newEmail, ...prev];
          });
        }
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR") {
          console.error("Supabase realtime connection failed.");
        }
      });

    return () => {
      isMounted = false;
      supabase.removeChannel(channel);
    };
  }, []);

  // Send email through the backend AI agent
  const handleSend = async () => {
    const trimmedQuery = query.trim();

    if (!trimmedQuery || loading) return;

    setLoading(true);
    setResponse(null);

    try {
      const res = await fetch(`${API_URL}/api/send-email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          context: trimmedQuery,
        }),
      });

      // Safely parse the server response
      const data = await res.json();

      if (!res.ok) {
        throw new Error(
          data.error || data.details || "Something went wrong on the server."
        );
      }

      // Your backend returns data containing the AI agent result
      const agentData = data.data;

      // Extract a readable message instead of displaying an object
      const message =
        typeof agentData === "string"
          ? agentData
          : agentData?.reply ||
            agentData?.message ||
            data.message ||
            "The request was processed.";

      const emailSent = Boolean(agentData?.emailSent);

      setResponse({
        text: message,
        ok: emailSent,
        emailSent,
        logged: data.logged,
        email: agentData?.email || null,
      });

      if (emailSent) {
        setQuery("");
      }
    } catch (err) {
      console.error("Send email error:", err);

      setResponse({
        text: err.message || "Unable to communicate with the backend.",
        ok: false,
        emailSent: false,
      });
    } finally {
      setLoading(false);
    }
  };

  // Ctrl + Enter or Cmd + Enter to send
  const handleKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      handleSend();
    }
  };

  return (
    <div className="layout">
      {/* SIDEBAR - SENT EMAIL HISTORY */}
      <aside className="sidebar">
        <div className="sidebar-header">
          <h2>Sent Mail History</h2>
          <span className="badge">{history.length}</span>
        </div>

        {historyError && (
          <p className="error-text">
            {historyError}
          </p>
        )}

        {!historyError && history.length === 0 && (
          <p className="empty">No mails sent yet.</p>
        )}

        <div className="history-list">
          {history.map((row) => (
            <div className="item" key={row.id}>
              <strong className="recipient">
                {row.mail_id || "Unknown recipient"}
              </strong>

              <p className="history-subject">
                {row.subject || "No subject"}
              </p>

              <small>
                {row.created_at
                  ? new Date(row.created_at).toLocaleString()
                  : "Unknown date"}
              </small>

              <details>
                <summary>View email content</summary>
                <pre>{row.content || "No content available."}</pre>
              </details>
            </div>
          ))}
        </div>
      </aside>

      {/* MAIN - AI MAIL AGENT */}
      <main className="main">
        <div className="card">
          <h1>Mail Agent</h1>

          <p className="subtitle">
            Describe the email you want to send. Include the recipient's
            email address and the purpose of the email.
          </p>

          <textarea
            rows={5}
            placeholder="Write a selection email for an SDE-1 role at NxtWave and send it to recipient@example.com..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={loading}
          />

          <div className="button-row">
            <button
              className="send-btn"
              onClick={handleSend}
              disabled={loading || !query.trim()}
            >
              {loading ? "Processing..." : "Send Email"}
            </button>
          </div>

          {/* AI AGENT RESPONSE */}
          {response && (
            <div
              className={`response ${
                response.ok ? "success" : "error"
              }`}
            >
              <strong>
                {response.ok
                  ? "Email sent successfully"
                  : "Email not confirmed as sent"}
              </strong>

              <p>{response.text}</p>

              {response.email?.recipientEmail && (
                <p>
                  <strong>Recipient:</strong>{" "}
                  {response.email.recipientEmail}
                </p>
              )}

              {response.email?.subject && (
                <p>
                  <strong>Subject:</strong>{" "}
                  {response.email.subject}
                </p>
              )}

              {response.emailSent && (
                <p className="status-line">
                  Email sending tool reported success.
                </p>
              )}

              {response.logged === false && response.emailSent && (
                <p className="status-line">
                  Email was sent, but saving its history failed.
                </p>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}