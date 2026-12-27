import * as cheerio from "cheerio";
import type { ShopOffer } from "../../types.ts";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function parseCoolshopHtml(
  html: string,
  setNum: string,
): ShopOffer | null {
  const $ = cheerio.load(html);
  const setPattern = new RegExp(`(?:^|\\D)${setNum}(?:\\D|$)`);

  let best: ShopOffer | null = null;

  $(".product__card").each((_idx, el) => {
    const card = $(el);
    const title = card.find(".product__card-title").text().trim();
    if (!title || !/lego/i.test(title) || !setPattern.test(title)) {
      return;
    }

    const priceText = card.find(".product__card-price").first().text().trim();
    const priceMatch = /(\d{1,3}(?:\.\d{3})+|\d+)/.exec(priceText);
    if (!priceMatch?.[1]) return;
    const priceDkk = Number.parseInt(priceMatch[1].replace(/\./g, ""), 10);
    if (!Number.isFinite(priceDkk) || priceDkk <= 0) return;

    const href = card.find(".product__card-link").first().attr("href");
    const url = href
      ? new URL(href, "https://www.coolshop.dk").toString()
      : undefined;

    const hasAddToBasket = card.find(".product__card-add-to-basket").length > 0;
    const cardText = card.text();
    const outOfStockText = /udsolgt|ikke på lager/i.test(cardText);
    const inStock = hasAddToBasket && !outOfStockText;

    if (!best || (inStock && !best.inStock) || priceDkk < best.priceDkk) {
      best = {
        shop: "Coolshop.dk",
        priceDkk,
        inStock,
        url,
      };
    }
  });

  return best;
}

export async function fetchCoolshopOffer(
  setNum: string,
): Promise<ShopOffer | null> {
  const url = `https://www.coolshop.dk/catalog/?q=lego+${encodeURIComponent(setNum)}`;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "da-DK,da;q=0.9,en;q=0.8",
      },
    });
    if (!res.ok) return null;
    const html = await res.text();
    return parseCoolshopHtml(html, setNum);
  } catch (err) {
    console.warn(
      `[coolshop] Failed for ${setNum}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}
