export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', margin: 0, background: '#14100c', color: '#f3e9d2' }}>
        {children}
      </body>
    </html>
  );
}
