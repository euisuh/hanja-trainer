/* global HTMLElement, customElements, document, AbortController, fetch, URL */
const languages = { kr: "ko", jp: "ja", cn: "zh" };
const names = { kr: "Korean", jp: "Japanese", cn: "Mandarin" };

class HanjaCard extends HTMLElement {
  static observedAttributes = ["key"];
  #request;

  connectedCallback() {
    this.#load();
  }

  disconnectedCallback() {
    this.#request?.abort();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.#load();
  }

  async #load() {
    this.#request?.abort();
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    const key = this.getAttribute("key")?.trim();
    if (!key) {
      root.textContent = "Choose a character with the key attribute.";
      return;
    }

    const request = new AbortController();
    this.#request = request;
    root.textContent = "Loading character…";
    const url = new URL(`/api/v1/characters/${encodeURIComponent(key)}`, import.meta.url);
    try {
      const response = await fetch(url, { credentials: "omit", signal: request.signal });
      if (!response.ok) throw new Error("Character unavailable");
      const entry = await response.json();
      if (request.signal.aborted) return;

      const heading = document.createElement("strong");
      heading.textContent = `${entry.key} · ${entry.meaningEn}`;
      const readings = document.createElement("dl");
      for (const track of entry.tracks) {
        const label = document.createElement("dt");
        label.textContent = names[track.track];
        const reading = document.createElement("dd");
        reading.lang = languages[track.track];
        const pronunciation = track.reading ?? track.pinyin ?? [track.on, track.kun].filter(Boolean).join(" / ");
        reading.textContent = `${track.glyph} · ${pronunciation}`;
        readings.append(label, reading);
      }
      const credit = document.createElement("a");
      credit.href = new URL("/datasets/cjk-v1.json", url);
      credit.textContent = "Hanja Trainer data and sources";
      root.replaceChildren(heading, readings, credit);
    } catch {
      if (!request.signal.aborted) root.textContent = "Character unavailable.";
    }
  }
}

if (!customElements.get("hanja-card")) customElements.define("hanja-card", HanjaCard);
