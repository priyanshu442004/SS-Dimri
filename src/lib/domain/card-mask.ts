// A bank card's number is never kept or shown in full (client, 26 Dec 2026: bill names carried the whole number):
// only its last four digits stay — "Pnb Card No.- •••• 1234".

const RUN = /\d(?:[ -]?\d){11,18}/g;

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Hides card numbers in a text. In a text about a card (or with `isCard`) every run of 12–19 digits is one; elsewhere
 * only a 15 / 16 digit run that is a valid card number, so an electricity or phone account number stays as it is.
 */
export function maskCards(text: string, isCard = /\bcard\b/i.test(text)): string {
  return text.replace(RUN, (run) => {
    const digits = run.replace(/\D/g, "");
    return isCard || ((digits.length === 15 || digits.length === 16) && /^[3-6]/.test(digits) && luhn(digits)) ? `•••• ${digits.slice(-4)}` : run;
  });
}

/** Name and account number of a bill, with a card's number hidden in both. */
export function maskBill<T extends { name: string; provider?: string | null; accountNumber: string | null; remark?: string | null }>(bill: T): T {
  const card = /\bcard\b/i.test(`${bill.name} ${bill.provider ?? ""}`);
  return {
    ...bill, name: maskCards(bill.name, card), accountNumber: bill.accountNumber && maskCards(bill.accountNumber, card),
    ...(bill.remark ? { remark: maskCards(bill.remark, card) } : {}),
  };
}
