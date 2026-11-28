import { useEffect, useId, useRef, useState } from "react";
import qrcode from "qrcode-generator";

const qrKind = {
  survey: {
    label: "QR code for the survey link",
    fallback: "Share the respondent link.",
  },
  lobby: {
    label: "QR code for the live lobby",
    fallback: "Share the lobby PIN.",
  },
};

export function ShareQr({
  path,
  kind,
  disabled,
}: {
  path: string;
  kind: keyof typeof qrKind;
  disabled: boolean;
}) {
  const panelId = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [open, setOpen] = useState(false);
  const [png, setPng] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!open || !canvas.current) return;

    try {
      const code = qrcode(0, "M");
      code.addData(new URL(path, window.location.origin).href);
      code.make();

      const size = code.getModuleCount();
      const modulePixels = 6;
      const margin = 4 * modulePixels;
      const image = canvas.current;
      image.width = image.height = size * modulePixels + 2 * margin;
      const surface = image.getContext("2d");
      if (!surface) throw new Error("QR rendering is unavailable");
      surface.fillStyle = "#fff";
      surface.fillRect(0, 0, image.width, image.height);
      surface.fillStyle = "#000";
      for (let row = 0; row < size; row++) {
        for (let column = 0; column < size; column++) {
          if (code.isDark(row, column)) {
            surface.fillRect(
              margin + column * modulePixels,
              margin + row * modulePixels,
              modulePixels,
              modulePixels,
            );
          }
        }
      }
      setPng(image.toDataURL("image/png"));
    } catch {
      setError(true);
    }
  }, [open, path]);

  return (
    <div className="share-qr">
      <button
        className="secondary"
        type="button"
        aria-controls={panelId}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setPng("");
          setError(false);
          setOpen(!open);
        }}
      >
        {(open ? "Hide " : "Show ") + kind + " QR code"}
      </button>
      <div id={panelId} hidden={!open}>
        {open && (
          <canvas
            ref={canvas}
            role="img"
            aria-label={qrKind[kind].label}
            hidden={!png}
          />
        )}
        {png && (
          <a
            role="link"
            aria-disabled={disabled}
            href={disabled ? undefined : png}
            download={kind + "-qr.png"}
          >
            Download {kind} QR code
          </a>
        )}
        {error && (
          <p role="status">QR code unavailable. {qrKind[kind].fallback}</p>
        )}
      </div>
    </div>
  );
}
