// Kaspit Fund Scraper v2 - fetches ALL money market fund data from Bizportal
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const OUTPUT = path.join(DATA_DIR, 'funds.json');

(async () => {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  console.log('📋 Loading Bizportal full fund list...');

  // Step 1: Collect ALL kaspit fund links by scrolling/paginating the list
  const allLinks = [];
  
  // The main list page + we'll also search by common fund house names
  const listPages = [
    'https://www.bizportal.co.il/capitalmarket/quote/mutualfunds/1120000',
  ];

  for (const url of listPages) {
    await page.goto(url, { timeout: 20000, waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4000);

    // Get all fund links
    const links = await page.evaluate(() => {
      const anchors = document.querySelectorAll('a');
      const result = [];
      for (const a of anchors) {
        if (a.href && a.href.includes('generalview')) {
          result.push({ text: a.innerText.trim(), href: a.href });
        }
      }
      return result;
    });

    // Filter for כספית
    links.filter(l => l.text.includes('כספית')).forEach(l => {
      if (!allLinks.find(x => x.href === l.href)) allLinks.push(l);
    });
  }

  // Step 2: Also try pagination - check if there are more pages
  // Try scrolling down to load more, or navigate to letter-based pages
  const letters = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט', 'י', 'כ', 'ל', 'מ', 'נ', 'פ', 'ק', 'ר', 'ש', 'ת'];
  
  for (const letter of letters) {
    try {
      const url = `https://www.bizportal.co.il/capitalmarket/quote/mutualfunds/1120000?letter=${encodeURIComponent(letter)}`;
      await page.goto(url, { timeout: 10000, waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2000);
      
      const links = await page.evaluate(() => {
        const anchors = document.querySelectorAll('a');
        const result = [];
        for (const a of anchors) {
          if (a.href && a.href.includes('generalview') && a.innerText.includes('כספית')) {
            result.push({ text: a.innerText.trim(), href: a.href });
          }
        }
        return result;
      });
      
      links.forEach(l => {
        if (!allLinks.find(x => x.href === l.href)) {
          allLinks.push(l);
          console.log(`  + ${l.text}`);
        }
      });
    } catch(e) {}
  }

  console.log(`\nFound ${allLinks.length} unique kaspit fund links\n`);

  // Step 3: Visit each fund detail page
  const funds = [];

  for (let i = 0; i < allLinks.length; i++) {
    const link = allLinks[i];
    try {
      process.stdout.write(`[${i + 1}/${allLinks.length}] ${link.text.substring(0, 40)}... `);
      await page.goto(link.href, { timeout: 12000, waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2000);

      const text = await page.evaluate(() => document.body.innerText);

      // Parse yields
      const yieldLine = text.split('\n').find(l => l.includes('% החודש:') && l.includes('% 12 חודשים:'));
      let monthly = null, ytd = null, threeMonth = null, yearly = null, stdDev = null, sharpe = null;

      if (yieldLine) {
        const m = yieldLine.match(/% החודש:([\d.-]+)%/);
        const y = yieldLine.match(/% השנה:([\d.-]+)%/);
        const m3 = yieldLine.match(/% 3 חודשים:([\d.-]+)%/);
        const y12 = yieldLine.match(/% 12 חודשים:([\d.-]+)%/);
        const sd = yieldLine.match(/סטיית תקן \(שנה\):([\d.-]+)/);
        const sh = yieldLine.match(/שארפ \(שנה\):([\d.-]+)/);
        if (m) monthly = parseFloat(m[1]);
        if (y) ytd = parseFloat(y[1]);
        if (m3) threeMonth = parseFloat(m3[1]);
        if (y12) yearly = parseFloat(y12[1]);
        if (sd) stdDev = parseFloat(sd[1]);
        if (sh) sharpe = parseFloat(sh[1]);
      }

      // Parse details
      const detailLine = text.split('\n').find(l => l.includes('היקף נכסים'));
      let assets = null, classification = '', subClass = '', fundNum = null;

      if (detailLine) {
        const a = detailLine.match(/היקף נכסים \(מ' ₪\)([\d,.]+)/);
        const c = detailLine.match(/סיווג ראשי(.*?)סיווג משני/);
        const s = detailLine.match(/סיווג משני(.*?)מדד השוואה/);
        const n = detailLine.match(/מספר נייר(\d+)/);
        if (a) assets = parseFloat(a[1].replace(/,/g, ''));
        if (c) classification = c[1].trim();
        if (s) subClass = s[1].trim();
        if (n) fundNum = n[1];
      }

      // Parse fees & manager
      let mgmtFee = null, trusteeFee = null, manager = '';
      const feeLine = text.split('\n').find(l => l.includes('דמי ניהול') && l.includes('דמי נאמנות'));
      if (feeLine) {
        const mf = feeLine.match(/דמי ניהול([\d.]+)%/);
        const tf = feeLine.match(/דמי נאמנות([\d.]+)%/);
        const mg = feeLine.match(/מנהל הקרן(.*?)נאמן/);
        if (mf) mgmtFee = parseFloat(mf[1]);
        if (tf) trusteeFee = parseFloat(tf[1]);
        if (mg) manager = mg[1].trim();
      }

      const isCurrency = link.text.includes('דולר') || link.text.includes('$');

      funds.push({
        name: link.text,
        fundNumber: fundNum,
        url: link.href,
        manager,
        classification,
        subClassification: subClass,
        isCurrency,
        assetsMillion: assets,
        managementFee: mgmtFee,
        trusteeFee,
        yields: {
          monthly, ytd, threeMonth, yearly, stdDev, sharpe,
          fiveYear: yearly ? parseFloat(((Math.pow(1 + yearly / 100, 5) - 1) * 100).toFixed(2)) : null
        }
      });

      console.log(`✓ Y:${yearly}% Fee:${mgmtFee}% Assets:${assets}M`);
    } catch (e) {
      console.log(`✗ ${e.message.substring(0, 50)}`);
    }
  }

  await browser.close();

  // Sort
  funds.sort((a, b) => {
    if (a.isCurrency !== b.isCurrency) return a.isCurrency ? 1 : -1;
    return (b.yields.yearly || 0) - (a.yields.yearly || 0);
  });

  const output = {
    lastUpdate: new Date().toISOString(),
    source: 'Bizportal (bizportal.co.il)',
    totalFunds: funds.length,
    shekelFunds: funds.filter(f => !f.isCurrency).length,
    dollarFunds: funds.filter(f => f.isCurrency).length,
    funds
  };

  fs.writeFileSync(OUTPUT, JSON.stringify(output, null, 2));
  console.log(`\n✅ Saved ${funds.length} funds (${output.shekelFunds} shekel | ${output.dollarFunds} dollar)`);
})();
