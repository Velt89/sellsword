// Day 1 placeholder board. Dec 5 builds the live board + ledger:
// mercenaries resolved from ENS at runtime, hire flow over x402,
// loot settled by Uniswap swaps on Sepolia.
const MERCENARIES = [
  { name: 'Kira', class: 'Scout', ens: 'kira.sellsword.eth', price: '0.5 HBAR', quest: 'Signal Hunt' },
  { name: 'Bruk', class: 'Bruiser', ens: 'bruk.sellsword.eth', price: '1 HBAR', quest: 'Guard Vault' },
  { name: 'Pip', class: 'Trader', ens: 'pip.sellsword.eth', price: '0.75 HBAR', quest: 'Arbitrage Run' },
];

export default function Home() {
  return (
    <main style={{ maxWidth: 760, margin: '0 auto', padding: '48px 20px' }}>
      <h1 style={{ fontSize: 44, margin: '0 0 8px' }}>Sellsword</h1>
      <p style={{ fontSize: 19, opacity: 0.85, marginTop: 0 }}>
        Hire an agent. Pay per quest. Keep the loot.
      </p>
      <p>
        Mercenary Agent RPG on Hedera Testnet + Ethereum Sepolia. Day 1:
        sellsword.eth is registered and the first x402 quest payment settles
        on-chain. The live board lands Dec 5.
      </p>
      <section>
        {MERCENARIES.map((m) => (
          <article key={m.ens} style={{ border: '1px solid #4a3b28', borderRadius: 12, padding: 16, marginBottom: 12 }}>
            <h2 style={{ margin: '0 0 4px' }}>{m.name} — {m.class}</h2>
            <p style={{ margin: 0, opacity: 0.85 }}>{m.ens} · {m.price}/quest · best: {m.quest}</p>
          </article>
        ))}
      </section>
    </main>
  );
}
