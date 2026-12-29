/**
 * Anti-Impulse Store Check Sub-View (inside "Пазар" tab):
 *   - Quick chips for Category, Season, Color (presets + free text), Style + EUR price input
 *   - Instant deterministic verdict (BUY / THINK / STOP) with Bulgarian reasons
 *   - Color compatibility % + projected CPW table (10 / 30 / 60 wears in EUR)
 *   - Horizontal scroll of real WebP thumbnails for existing similar active garments
 *     with strict URL.revokeObjectURL cleanup
 *   - "Добави директно в гардероба" prefill button on BUY or THINK verdicts
 */

import { evaluatePurchaseCandidate } from "../anti_impulse.js";
import { formatEur } from "../engine.js";
import {
  STORE_CANDIDATE_ID,
  STUDIO_THEME_META_KEY,
  buildMannequinLayout,
  buildTryOnOutfitsForCandidate,
  normalizeStudioTheme,
  swapGarmentInSlots,
} from "../mannequin.js";
import {
  SAVINGS_BUDGET_META_KEY,
  calculateYearFinancialSummary,
  normalizeSavingsBudgetState,
  recordAvoidedPurchase,
} from "../savings_budget.js";
import {
  CATEGORY_LABELS,
  COLOR_PRESETS,
  SEASON_LABELS,
  STYLE_LABELS,
  VALID_CATEGORIES,
  VALID_SEASONS,
  VALID_STYLES,
  utcNowIso,
} from "../schema.js";
import {
  mountMannequinStage,
  shareOrDownloadMannequinCard,
} from "./mannequin_view.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const PLACEHOLDER_SVG = `
  <svg viewBox="0 0 48 48" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M24 12a4 4 0 0 0-4 4c0 1.8 1.2 3 3 3.6l1 .4v3"/>
    <path d="M24 23 9 32.5a2 2 0 0 0 1 3.7h28a2 2 0 0 0 1-3.7L24 23Z"/>
  </svg>
`;

function verdictCssClass(verdict) {
  if (verdict === "BUY") return "verdict-buy";
  if (verdict === "STOP") return "verdict-stop";
  return "verdict-think";
}

function verdictPillClass(verdict) {
  if (verdict === "BUY") return "pill-optimal";
  if (verdict === "STOP") return "pill-gap";
  return "pill-surplus";
}

function buildSimilarEntries(result) {
  const seen = new Set();
  const entries = [];

  for (const garment of result.exact_color_matches) {
    if (!seen.has(garment.id)) {
      seen.add(garment.id);
      entries.push({ garment, badge: "Същият цвят", badgeClass: "pill-gap" });
    }
  }
  for (const garment of result.same_slot_items) {
    if (!seen.has(garment.id)) {
      seen.add(garment.id);
      entries.push({ garment, badge: "Същият слот", badgeClass: "pill-neutral" });
    }
  }
  return entries;
}

export function renderAntiImpulseView(
  container,
  { headerHtml = "", garments, targetProfile, laundryState = null, meta = {}, draft, dbApi, actions },
) {
  const activeObjectUrls = new Set();
  let mountedTryOnMannequin = null;
  let storePhotoBlob = null;
  let storePhotoPreviewUrl = null;
  let selectedTryOnIdx = 0;
  let liveTryOnVariants = [];
  let studioTheme = normalizeStudioTheme(meta && meta[STUDIO_THEME_META_KEY]);
  let disposed = false;

  const destroyTryOnMannequin = () => {
    if (mountedTryOnMannequin && typeof mountedTryOnMannequin.destroy === "function") {
      mountedTryOnMannequin.destroy();
    }
    mountedTryOnMannequin = null;
  };

  const revokeAllUrls = () => {
    destroyTryOnMannequin();
    for (const url of activeObjectUrls) {
      URL.revokeObjectURL(url);
    }
    activeObjectUrls.clear();
  };

  const clearStorePhoto = () => {
    if (storePhotoPreviewUrl) {
      URL.revokeObjectURL(storePhotoPreviewUrl);
      storePhotoPreviewUrl = null;
    }
    storePhotoBlob = null;
  };

  const cleanup = () => {
    disposed = true;
    revokeAllUrls();
    clearStorePhoto();
  };

  const downscaleStorePhotoInRam = async (file) => {
    if (!(file instanceof Blob) || file.size === 0) {
      throw new Error("Невалидна снимка.");
    }
    let drawable = null;
    let width = 0;
    let height = 0;
    let closeDrawable = () => {};
    if (typeof globalThis.createImageBitmap === "function") {
      const bitmap = await globalThis.createImageBitmap(file);
      drawable = bitmap;
      width = bitmap.width;
      height = bitmap.height;
      closeDrawable = () => {
        if (typeof bitmap.close === "function") bitmap.close();
      };
    } else {
      const tempUrl = URL.createObjectURL(file);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Неуспешно декодиране на снимката."));
        el.src = tempUrl;
      });
      drawable = img;
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      closeDrawable = () => URL.revokeObjectURL(tempUrl);
    }

    try {
      const maxSide = 1024;
      const longEdge = Math.max(width, height);
      const scale = longEdge > maxSide ? maxSide / longEdge : 1;
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return file;
      }
      ctx.clearRect(0, 0, targetW, targetH);
      ctx.drawImage(drawable, 0, 0, targetW, targetH);
      const targetMime = file.type === "image/png" ? "image/png" : "image/webp";
      const outBlob = await new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob || file), targetMime, 0.85);
      });
      return outBlob;
    } finally {
      closeDrawable();
    }
  };

  const handleStudioThemeChange = async (nextTheme) => {
    studioTheme = normalizeStudioTheme(nextTheme);
    if (meta && typeof meta === "object") {
      meta[STUDIO_THEME_META_KEY] = studioTheme;
    }
    if (dbApi && typeof dbApi.setMeta === "function") {
      try {
        await dbApi.setMeta(STUDIO_THEME_META_KEY, studioTheme);
      } catch (err) {
        console.warn("Failed to persist studio_theme preference:", err);
      }
    }
  };

  const currentDraft = {
    category: draft && VALID_CATEGORIES.includes(draft.category) ? draft.category : "tshirt",
    season: draft && VALID_SEASONS.includes(draft.season) ? draft.season : "all_season",
    color_primary:
      draft && typeof draft.color_primary === "string" && draft.color_primary.trim()
        ? draft.color_primary
        : "black",
    style: draft && VALID_STYLES.includes(draft.style) ? draft.style : "casual",
    price_eur: draft && typeof draft.price_eur === "string" ? draft.price_eur : "",
  };

  const syncDraft = () => {
    if (actions && typeof actions.updateAntiImpulseDraft === "function") {
      actions.updateAntiImpulseDraft({ ...currentDraft });
    }
  };

  const renderEvaluationHtml = () => {
    const rawPrice = currentDraft.price_eur.trim();
    let parsedPrice = null;
    if (rawPrice !== "") {
      const numeric = Number(rawPrice);
      if (!Number.isFinite(numeric) || numeric < 0) {
        return `
          <div class="status-banner err" role="alert">
            Въведи валидна неотрицателна цена в EUR (напр. 35.00) или остави полето празно.
          </div>
        `;
      }
      parsedPrice = numeric;
    }

    if (!currentDraft.color_primary.trim()) {
      return `
        <div class="status-banner err" role="alert">
          Избери или въведи цвят, за да получиш Anti-Impulse оценка.
        </div>
      `;
    }

    let result;
    try {
      result = evaluatePurchaseCandidate(
        {
          category: currentDraft.category,
          season: currentDraft.season,
          color_primary: currentDraft.color_primary.trim(),
          style: currentDraft.style,
          price_eur: parsedPrice,
        },
        garments,
        targetProfile,
      );
    } catch (err) {
      return `
        <div class="status-banner err" role="alert">
          Невалидни параметри: ${escapeHtml(err.message)}
        </div>
      `;
    }

    const compatText =
      result.compatibility.score_pct !== null
        ? `${result.compatibility.score_pct}% (${result.compatibility.compatible_count}/${result.compatibility.compared_count})`
        : "Няма база";

    const slotBadge =
      result.slot_status.state === "gap"
        ? `<span class="pill pill-gap">Дефицит (${result.slot_status.active}/${result.slot_status.min_qty})</span>`
        : result.slot_status.state === "surplus"
          ? `<span class="pill pill-surplus">Излишък (${result.slot_status.active}/${result.slot_status.max_qty})</span>`
          : result.slot_status.state === "optimal"
            ? `<span class="pill pill-optimal">Оптимално (${result.slot_status.active}/${result.slot_status.max_qty})</span>`
            : `<span class="pill pill-neutral">Извън профила (${result.slot_status.active})</span>`;

    const cpwHtml = result.projected_cpw
      ? `
        <section class="card action-stack">
          <div class="section-header" style="margin-bottom: 0;">
            <div>
              <h3 class="section-title">Прогнозен Cost-Per-Wear (EUR)</h3>
              <p class="section-hint">
                При цена ${escapeHtml(formatEur(result.projected_cpw.price_eur))}
                ${
                  result.budget_delta_eur !== null
                    ? `• Спрямо цел (${escapeHtml(formatEur(result.slot_status.est_unit_price_eur))}): ${
                        result.budget_delta_eur > 0
                          ? `+${escapeHtml(formatEur(result.budget_delta_eur))}`
                          : escapeHtml(formatEur(result.budget_delta_eur))
                      }`
                    : ""
                }
              </p>
            </div>
          </div>
          <div class="cpw-grid">
            <div class="cpw-cell">
              <span class="cpw-label">10 носения</span>
              <span class="cpw-val">${escapeHtml(formatEur(result.projected_cpw.cpw_10_eur))}</span>
              <span class="cpw-sub">€/носене</span>
            </div>
            <div class="cpw-cell">
              <span class="cpw-label">30 носения</span>
              <span class="cpw-val text-blue">${escapeHtml(formatEur(result.projected_cpw.cpw_30_eur))}</span>
              <span class="cpw-sub">€/носене</span>
            </div>
            <div class="cpw-cell">
              <span class="cpw-label">60 носения</span>
              <span class="cpw-val text-optimal">${escapeHtml(formatEur(result.projected_cpw.cpw_60_eur))}</span>
              <span class="cpw-sub">€/носене</span>
            </div>
          </div>
        </section>
      `
      : "";

    const similarEntries = buildSimilarEntries(result);
    const similarHtml =
      similarEntries.length > 0
        ? `
          <section class="card action-stack">
            <div class="section-header" style="margin-bottom: 0;">
              <div>
                <h3 class="section-title">Вече налични сходни дрехи (${similarEntries.length})</h3>
                <p class="section-hint">Активни дрехи в същия цвят или същата категория и сезон</p>
              </div>
            </div>
            <div class="similar-scroll" aria-label="Сходни налични дрехи">
              ${similarEntries
                .map(({ garment, badge, badgeClass }) => {
                  const catLabel = CATEGORY_LABELS[garment.category] || garment.category;
                  const seasonLabel = SEASON_LABELS[garment.season] || garment.season;
                  return `
                    <article class="similar-card">
                      <div class="similar-thumb" data-ai-thumb="${escapeHtml(garment.image_rel_path || "")}">
                        ${PLACEHOLDER_SVG}
                      </div>
                      <span class="pill ${escapeHtml(badgeClass)}">${escapeHtml(badge)}</span>
                      <div class="similar-title">${escapeHtml(catLabel)}</div>
                      <div class="similar-meta">${escapeHtml(garment.color_primary)} • ${escapeHtml(seasonLabel)}</div>
                    </article>
                  `;
                })
                .join("")}
            </div>
          </section>
        `
        : `
          <section class="card">
            <div class="section-header" style="margin-bottom: 0;">
              <div>
                <h3 class="section-title">Сходни налични дрехи (0)</h3>
                <p class="section-hint">Нямаш активни дрехи в същия цвят или същия слот.</p>
              </div>
            </div>
          </section>
        `;

    const addButtonHtml =
      result.verdict === "BUY" || result.verdict === "THINK"
        ? `
          <button type="button" class="btn btn-primary btn-full" data-ai-add-garment>
            Добави директно в гардероба
          </button>
        `
        : "";

    const saveAvoidedButtonHtml =
      parsedPrice !== null &&
      parsedPrice > 0 &&
      (result.verdict === "STOP" || result.verdict === "THINK")
        ? `
          <button
            type="button"
            class="btn btn-save-avoided btn-full"
            data-ai-save-avoided="${escapeHtml(result.verdict)}"
          >
            Отказах се (Спестих ${parsedPrice.toFixed(2)} €)
          </button>
        `
        : "";

    const tryOnRes = buildTryOnOutfitsForCandidate(
      {
        id: STORE_CANDIDATE_ID,
        category: currentDraft.category,
        season: currentDraft.season,
        color_primary: currentDraft.color_primary.trim(),
        style: currentDraft.style,
        isStoreCandidate: true,
      },
      garments,
      laundryState,
      { maxVariants: 3, nowIso: utcNowIso() },
    );
    liveTryOnVariants = tryOnRes.variants.map((v) => ({
      ...v,
      slots: v.slots.map((s) => ({ ...s })),
      reasons: [...v.reasons],
    }));
    if (selectedTryOnIdx >= liveTryOnVariants.length) {
      selectedTryOnIdx = 0;
    }

    const tryOnHtml =
      liveTryOnVariants.length === 0
        ? `
          <section class="card action-stack">
            <h3 class="section-title">Как стои с твоя гардероб (Проба на манекен)</h3>
            <p class="section-hint">
              ${escapeHtml(
                tryOnRes.warnings[0] ||
                  "Добави поне 1 чиста активна дреха, за да видиш проба на манекен.",
              )}
            </p>
          </section>
        `
        : `
          <section class="card action-stack">
            <div class="section-header" style="margin-bottom: 0;">
              <div>
                <h3 class="section-title">Как стои с твоя гардероб (Проба на манекен)</h3>
                <p class="section-hint">
                  ${storePhotoBlob ? "Използва снимката от магазина (само в RAM)" : "Цветен силует на дрехата от магазина"} • ${liveTryOnVariants.length} комбинации
                </p>
              </div>
              <span class="pill pill-blue" id="tryon-harmony-badge">${liveTryOnVariants[selectedTryOnIdx].harmony_pct}% цвят</span>
            </div>

            ${
              liveTryOnVariants.length > 1
                ? `
                  <div class="tryon-variant-tabs" role="tablist" aria-label="Варианти за проба">
                    ${liveTryOnVariants
                      .map(
                        (v, idx) => `
                          <button
                            type="button"
                            role="tab"
                            class="tryon-tab-btn ${idx === selectedTryOnIdx ? "active" : ""}"
                            data-tryon-tab="${idx}"
                            aria-selected="${idx === selectedTryOnIdx ? "true" : "false"}"
                          >
                            Визия #${idx + 1} (${v.harmony_pct}%)
                          </button>
                        `,
                      )
                      .join("")}
                  </div>
                `
                : ""
            }

            <div id="tryon-mannequin-mount"></div>

            <p class="section-hint" style="margin: 0; font-size: 0.78rem;">
              Тапни върху твоите дрехи за смяна (Tap-to-Swap). Снимката от магазина не се записва в базата.
            </p>

            <button type="button" class="btn btn-full" id="tryon-share-btn">
              Сподели картичка от пробата
            </button>
          </section>
        `;

    return `
      <section class="verdict-banner ${verdictCssClass(result.verdict)}" role="status" aria-live="polite">
        <div class="verdict-head">
          <div>
            <span class="pill ${verdictPillClass(result.verdict)}">${escapeHtml(result.verdict)}</span>
            <h2 class="verdict-title">${escapeHtml(result.verdict_label)}</h2>
          </div>
        </div>

        <div class="verdict-metrics">
          <div class="verdict-metric-item">
            <span class="kpi-label">Цветова съвместимост</span>
            <span class="verdict-metric-val">${escapeHtml(compatText)}</span>
          </div>
          <div class="verdict-metric-item">
            <span class="kpi-label">Слот в профила</span>
            <div>${slotBadge}</div>
          </div>
        </div>

        <ul class="verdict-reasons">
          ${result.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}
        </ul>

        ${saveAvoidedButtonHtml}
        ${addButtonHtml}
      </section>

      ${tryOnHtml}
      ${cpwHtml}
      ${similarHtml}
    `;
  };

  const hydrateThumbs = (scopeEl) => {
    const thumbNodes = Array.from(scopeEl.querySelectorAll("[data-ai-thumb]"));
    for (const thumbEl of thumbNodes) {
      const relPath = thumbEl.getAttribute("data-ai-thumb");
      if (!relPath) continue;
      dbApi
        .getMediaBlob(relPath)
        .then((blob) => {
          if (disposed || !blob || !thumbEl.isConnected) {
            return;
          }
          const imgUrl = URL.createObjectURL(blob);
          activeObjectUrls.add(imgUrl);
          const img = document.createElement("img");
          img.src = imgUrl;
          img.alt = "Снимка на сходна дреха";
          img.loading = "lazy";
          thumbEl.innerHTML = "";
          thumbEl.appendChild(img);
        })
        .catch((err) => {
          console.error(`Failed to load Anti-Impulse thumbnail for ${relPath}:`, err);
        });
    }
  };

  const wireEvaluationActions = (evalRoot) => {
    const saveAvoidedBtn = evalRoot.querySelector("[data-ai-save-avoided]");
    if (saveAvoidedBtn) {
      saveAvoidedBtn.addEventListener("click", async () => {
        const verdict = saveAvoidedBtn.getAttribute("data-ai-save-avoided") || "STOP";
        const rawPrice = currentDraft.price_eur.trim();
        const numericPrice = rawPrice !== "" ? Number(rawPrice) : null;
        if (numericPrice === null || !Number.isFinite(numericPrice) || numericPrice <= 0) {
          actions.showToast("Въведи положителна цена в EUR, за да запишеш спестената сума.", "error");
          return;
        }
        saveAvoidedBtn.disabled = true;
        try {
          const nowIso = utcNowIso();
          const latestState = normalizeSavingsBudgetState(
            await dbApi.getMeta(SAVINGS_BUDGET_META_KEY),
          );
          const nextState = recordAvoidedPurchase(
            latestState,
            {
              category: currentDraft.category,
              season: currentDraft.season,
              color_primary: currentDraft.color_primary.trim(),
              price_eur: numericPrice,
              note: "Anti-Impulse отказ в магазина",
            },
            verdict,
            nowIso,
          );
          await dbApi.setMeta(SAVINGS_BUDGET_META_KEY, nextState);
          const yearSummary = calculateYearFinancialSummary(garments, nextState, nowIso);
          await actions.reloadData({
            toast: `Браво! Спести ${numericPrice.toFixed(2)} € — общо ${yearSummary.saved_eur.toFixed(2)} € тази година`,
            toastType: "success",
          });
        } catch (err) {
          saveAvoidedBtn.disabled = false;
          actions.showToast(`Грешка при запис на спестена сума: ${err.message}`, "error");
        }
      });
    }

    const addBtn = evalRoot.querySelector("[data-ai-add-garment]");
    if (addBtn) {
      addBtn.addEventListener("click", () => {
        const rawPrice = currentDraft.price_eur.trim();
        const numericPrice = rawPrice !== "" ? Number(rawPrice) : null;
        const safePrice =
          numericPrice !== null && Number.isFinite(numericPrice) && numericPrice >= 0
            ? numericPrice
            : null;
        actions.openCaptureWithPrefill({
          category: currentDraft.category,
          season: currentDraft.season,
          color_primary: currentDraft.color_primary.trim(),
          style: currentDraft.style,
          purchase_price_eur: safePrice,
          source: "anti_impulse",
        });
      });
    }

    const mountActiveTryOn = () => {
      destroyTryOnMannequin();
      const mountEl = evalRoot.querySelector("#tryon-mannequin-mount");
      const currentVariant = liveTryOnVariants[selectedTryOnIdx];
      if (!mountEl || !currentVariant) return;

      const extraBlobs = storePhotoBlob
        ? new Map([[STORE_CANDIDATE_ID, storePhotoBlob]])
        : null;

      mountedTryOnMannequin = mountMannequinStage(mountEl, {
        slots: currentVariant.slots,
        studioTheme,
        showOuterwear: true,
        harmonyPct: currentVariant.harmony_pct,
        interactiveSwap: true,
        lockedGarmentIds: new Set([STORE_CANDIDATE_ID]),
        garments,
        laundryState,
        includeLaundry: false,
        dbApi,
        extraBlobsById: extraBlobs,
        onThemeChange: handleStudioThemeChange,
        onSwapGarment: (slotKey, nextGarment) => {
          const cur = liveTryOnVariants[selectedTryOnIdx];
          if (!cur) return;
          const swapped = swapGarmentInSlots(cur.slots, slotKey, nextGarment, utcNowIso());
          liveTryOnVariants[selectedTryOnIdx] = {
            ...cur,
            slots: swapped.slots,
            signature: swapped.signature,
            harmony_pct: swapped.harmony_pct,
            score_pct: swapped.score_pct,
            reasons: swapped.reasons,
          };
          const badgeEl = evalRoot.querySelector("#tryon-harmony-badge");
          if (badgeEl) badgeEl.textContent = `${swapped.harmony_pct}% цвят`;
          const tabEl = evalRoot.querySelector(`[data-tryon-tab="${selectedTryOnIdx}"]`);
          if (tabEl) tabEl.textContent = `Визия #${selectedTryOnIdx + 1} (${swapped.harmony_pct}%)`;
          if (mountedTryOnMannequin) {
            mountedTryOnMannequin.update({
              slots: swapped.slots,
              harmonyPct: swapped.harmony_pct,
              studioTheme,
              extraBlobsById: extraBlobs,
            });
          }
        },
      });
    };

    mountActiveTryOn();

    evalRoot.querySelectorAll("[data-tryon-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-tryon-tab"));
        if (!Number.isInteger(idx) || !liveTryOnVariants[idx]) return;
        selectedTryOnIdx = idx;
        evalRoot.querySelectorAll("[data-tryon-tab]").forEach((el) => {
          const isCurrent = el === btn;
          el.classList.toggle("active", isCurrent);
          el.setAttribute("aria-selected", isCurrent ? "true" : "false");
        });
        const badgeEl = evalRoot.querySelector("#tryon-harmony-badge");
        if (badgeEl) badgeEl.textContent = `${liveTryOnVariants[idx].harmony_pct}% цвят`;
        mountActiveTryOn();
      });
    });

    const shareBtn = evalRoot.querySelector("#tryon-share-btn");
    if (shareBtn) {
      shareBtn.addEventListener("click", async () => {
        const variant = liveTryOnVariants[selectedTryOnIdx];
        if (!variant || !mountedTryOnMannequin) return;
        try {
          const extraBlobs = storePhotoBlob
            ? new Map([[STORE_CANDIDATE_ID, storePhotoBlob]])
            : null;
          const layout = buildMannequinLayout(variant.slots, {
            showOuterwear: mountedTryOnMannequin.getShowOuterwear(),
          });
          const res = await shareOrDownloadMannequinCard({
            layout,
            dbApi,
            extraBlobsById: extraBlobs,
            studioTheme,
            metaInfo: {
              title: "Проба в магазина",
              subtitle: `${CATEGORY_LABELS[currentDraft.category] || currentDraft.category} • ${currentDraft.color_primary}`,
              harmonyPct: variant.harmony_pct,
            },
            filename: "wardrobe-store-tryon.png",
          });
          if (res.method === "shared") {
            actions.showToast("Картичката от пробата е споделена!", "success");
          } else if (res.method === "downloaded") {
            actions.showToast("Картичката от пробата е свалена.", "success");
          }
        } catch (err) {
          actions.showToast(`Грешка при споделяне: ${err.message}`, "error");
        }
      });
    }
  };

  const refreshEvaluationOnly = () => {
    const evalRoot = container.querySelector("#anti-impulse-result");
    if (!evalRoot) return;
    revokeAllUrls();
    evalRoot.innerHTML = renderEvaluationHtml();
    wireEvaluationActions(evalRoot);
    hydrateThumbs(evalRoot);
  };

  const paintAll = () => {
    revokeAllUrls();

    container.innerHTML = `
      ${headerHtml}

      <section class="card action-stack">
        <div class="section-header" style="margin-bottom: 0;">
          <div>
            <h2 class="section-title">Anti-Impulse проверка в магазина</h2>
            <p class="section-hint">Въведи параметрите на дрехата за мигновена присъда и CPW в EUR</p>
          </div>
        </div>

        <div>
          <div class="chip-group-label">Категория</div>
          <div class="chip-scroll">
            ${VALID_CATEGORIES.map(
              (cat) => `
                <button
                  type="button"
                  class="chip tap-chip ${currentDraft.category === cat ? "active" : ""}"
                  data-ai-category="${escapeHtml(cat)}"
                >
                  ${escapeHtml(CATEGORY_LABELS[cat])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <div>
          <div class="chip-group-label">Сезон</div>
          <div class="chip-scroll">
            ${VALID_SEASONS.map(
              (season) => `
                <button
                  type="button"
                  class="chip tap-chip ${currentDraft.season === season ? "active" : ""}"
                  data-ai-season="${escapeHtml(season)}"
                >
                  ${escapeHtml(SEASON_LABELS[season])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <div>
          <div class="chip-group-label">Цвят</div>
          <div class="chip-scroll">
            ${COLOR_PRESETS.map(
              (preset) => `
                <button
                  type="button"
                  class="chip tap-chip ${currentDraft.color_primary.toLowerCase() === preset.key ? "active" : ""}"
                  data-ai-color="${escapeHtml(preset.key)}"
                >
                  <span class="color-swatch" style="background:${escapeHtml(preset.swatch)};"></span>
                  <span>${escapeHtml(preset.label)}</span>
                </button>
              `,
            ).join("")}
          </div>
          <input
            id="ai-custom-color-input"
            type="text"
            class="text-input"
            style="margin-top: 8px;"
            maxlength="64"
            placeholder="Или въведи друг цвят (напр. маслинен, charcoal, camel)…"
            value="${escapeHtml(currentDraft.color_primary)}"
            aria-label="Цвят на кандидата"
          >
        </div>

        <div>
          <div class="chip-group-label">Стил</div>
          <div class="chip-scroll">
            ${VALID_STYLES.map(
              (style) => `
                <button
                  type="button"
                  class="chip tap-chip ${currentDraft.style === style ? "active" : ""}"
                  data-ai-style="${escapeHtml(style)}"
                >
                  ${escapeHtml(STYLE_LABELS[style])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <label class="form-field">
          <span class="form-label">Цена в магазина (EUR, по желание)</span>
          <input
            id="ai-price-input"
            type="number"
            inputmode="decimal"
            min="0"
            step="0.01"
            class="text-input"
            placeholder="напр. 49.90"
            value="${escapeHtml(currentDraft.price_eur)}"
          >
        </label>

        <div class="store-photo-bar">
          <input
            id="ai-store-photo-input"
            type="file"
            accept="image/*"
            class="hidden"
          >
          <button type="button" class="btn btn-blue btn-full" id="ai-store-photo-btn">
            📷 Снимай дрехата в магазина (само за проба)
          </button>
          <div id="ai-store-photo-preview-host">
            ${
              storePhotoPreviewUrl
                ? `
                  <div class="store-photo-preview-row">
                    <img src="${escapeHtml(storePhotoPreviewUrl)}" alt="Снимка за проба" class="store-photo-preview-img">
                    <span class="section-hint" style="margin: 0; flex: 1;">Само в RAM — не се пази в базата</span>
                    <button type="button" class="btn btn-danger" id="ai-store-photo-clear-btn" style="padding: 6px 12px; font-size: 0.8rem;">
                      Премахни
                    </button>
                  </div>
                `
                : ""
            }
          </div>
        </div>
      </section>

      <div id="anti-impulse-result" class="action-stack">
        ${renderEvaluationHtml()}
      </div>
    `;

    // Wire chip selectors
    container.querySelectorAll("[data-ai-category]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentDraft.category = btn.getAttribute("data-ai-category");
        syncDraft();
        container
          .querySelectorAll("[data-ai-category]")
          .forEach((el) => el.classList.toggle("active", el === btn));
        refreshEvaluationOnly();
      });
    });

    container.querySelectorAll("[data-ai-season]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentDraft.season = btn.getAttribute("data-ai-season");
        syncDraft();
        container
          .querySelectorAll("[data-ai-season]")
          .forEach((el) => el.classList.toggle("active", el === btn));
        refreshEvaluationOnly();
      });
    });

    container.querySelectorAll("[data-ai-color]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentDraft.color_primary = btn.getAttribute("data-ai-color");
        syncDraft();
        container
          .querySelectorAll("[data-ai-color]")
          .forEach((el) => el.classList.toggle("active", el === btn));
        const customInput = container.querySelector("#ai-custom-color-input");
        if (customInput) {
          customInput.value = currentDraft.color_primary;
        }
        refreshEvaluationOnly();
      });
    });

    container.querySelectorAll("[data-ai-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentDraft.style = btn.getAttribute("data-ai-style");
        syncDraft();
        container
          .querySelectorAll("[data-ai-style]")
          .forEach((el) => el.classList.toggle("active", el === btn));
        refreshEvaluationOnly();
      });
    });

    const customColorInput = container.querySelector("#ai-custom-color-input");
    if (customColorInput) {
      customColorInput.addEventListener("input", (event) => {
        currentDraft.color_primary = event.target.value;
        syncDraft();
        const lower = currentDraft.color_primary.trim().toLowerCase();
        container
          .querySelectorAll("[data-ai-color]")
          .forEach((el) => el.classList.toggle("active", el.getAttribute("data-ai-color") === lower));
        refreshEvaluationOnly();
      });
    }

    const priceInput = container.querySelector("#ai-price-input");
    if (priceInput) {
      priceInput.addEventListener("input", (event) => {
        currentDraft.price_eur = event.target.value;
        syncDraft();
        refreshEvaluationOnly();
      });
    }

    const renderStorePhotoPreview = () => {
      const host = container.querySelector("#ai-store-photo-preview-host");
      if (!host) return;
      host.innerHTML = storePhotoPreviewUrl
        ? `
          <div class="store-photo-preview-row">
            <img src="${escapeHtml(storePhotoPreviewUrl)}" alt="Снимка за проба" class="store-photo-preview-img">
            <span class="section-hint" style="margin: 0; flex: 1;">Само в RAM — не се пази в базата</span>
            <button type="button" class="btn btn-danger" id="ai-store-photo-clear-btn" style="padding: 6px 12px; font-size: 0.8rem;">
              Премахни
            </button>
          </div>
        `
        : "";
      const clearBtn = host.querySelector("#ai-store-photo-clear-btn");
      if (clearBtn) {
        clearBtn.addEventListener("click", () => {
          clearStorePhoto();
          renderStorePhotoPreview();
          refreshEvaluationOnly();
        });
      }
    };

    const storePhotoBtn = container.querySelector("#ai-store-photo-btn");
    const storePhotoInput = container.querySelector("#ai-store-photo-input");
    if (storePhotoBtn && storePhotoInput) {
      storePhotoBtn.addEventListener("click", () => storePhotoInput.click());
      storePhotoInput.addEventListener("change", async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = "";
        if (!file) return;
        try {
          const ramBlob = await downscaleStorePhotoInRam(file);
          if (disposed) return;
          clearStorePhoto();
          storePhotoBlob = ramBlob;
          storePhotoPreviewUrl = URL.createObjectURL(ramBlob);
          renderStorePhotoPreview();
          refreshEvaluationOnly();
        } catch (err) {
          actions.showToast(`Неуспешно зареждане на снимка за проба: ${err.message}`, "error");
        }
      });
    }
    const existingClearBtn = container.querySelector("#ai-store-photo-clear-btn");
    if (existingClearBtn) {
      existingClearBtn.addEventListener("click", () => {
        clearStorePhoto();
        renderStorePhotoPreview();
        refreshEvaluationOnly();
      });
    }

    const evalRoot = container.querySelector("#anti-impulse-result");
    if (evalRoot) {
      wireEvaluationActions(evalRoot);
      hydrateThumbs(evalRoot);
    }
  };

  paintAll();
  return cleanup;
}
