// Scratch: verify corrected client_id regex
const cases = [
  'client_id:"wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t"',
  "client_id:'wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t'",
  'client_id=wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t',
  'client_id: wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t',
  'client_application_id:46941,client_id:"wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t",client_is_expiring:!1',
];
const re = new RegExp("client_id[=:]\\s*[\"']?([a-zA-Z0-9]{32})");
for (const c of cases) {
  console.log(re.exec(c)?.[1] ?? 'NO MATCH', '<=', c.slice(0, 60));
}
