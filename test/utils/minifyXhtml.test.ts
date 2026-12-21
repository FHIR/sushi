import { minifyXhtml } from '../../src/utils/minifyXhtml';

describe('minifyXhtml', () => {
  it.each([
    [' \n<div>  a\t b\r\n c </div> ', '<div>a b c</div>'],
    ['<div>a<b>b</b>c</div>', '<div>a<b>b</b>c</div>'],
    ['<div> <b> a </b> <i> b </i> </div>', '<div><b>a </b><i>b</i></div>'],
    ['<div>a  <img src="x" />  b</div>', '<div>a <img src="x"/> b</div>'],
    [
      '<div><a\n    href="profile.html"\t  title="a  >  b">Profile</a></div>',
      '<div><a href="profile.html" title="a  >  b">Profile</a></div>'
    ],
    [
      "<div><img\r\n  src='x'   alt='a  b\n c'  /></div>",
      "<div><img src='x' alt='a  b\n c'/></div>"
    ],
    [
      '<div>Patient reported <q>pain </q> today</div>',
      '<div>Patient reported <q>pain</q> today</div>'
    ],
    ['<div>(<q><b> b </b></q>)</div>', '<div>(<q><b>b</b></q>)</div>'],
    [
      '<div>a  <q xml:space="preserve">  b  </q>  c</div>',
      '<div>a <q xml:space="preserve">  b  </q> c</div>'
    ],
    ['<div>a\u00a0\u00a0b  c</div>', '<div>a\u00a0\u00a0b c</div>'],
    [
      "<div><SPAN ID='a' title='x >  y'>a  b</SPAN></div>",
      "<div><SPAN ID='a' title='x >  y'>a b</SPAN></div>"
    ],
    [
      '<div><pre>  a\n <b> b  c </b> </pre> d  e </div>',
      '<div><pre>  a\n <b> b  c </b> </pre>d e</div>'
    ],
    [
      '<div xml:space=\'preserve\'>  <span>a  b</span><p xml:space="default"> a  b </p>  </div>',
      '<div xml:space=\'preserve\'>  <span>a  b</span><p xml:space="default">a b</p>  </div>'
    ],
    [
      '<div title=\' xml:space="preserve"\'> a  b </div>',
      '<div title=\' xml:space="preserve"\'>a b</div>'
    ],
    ['<div>a  <!-- x > y -->  b</div>', '<div>a <!-- x > y -->b</div>'],
    ['<div>a  <![CDATA[<p>  b]]>  c</div>', '<div>a <![CDATA[<p>  b]]> c</div>'],
    ['<!DOCTYPE div><div>a  b</div>', '<!DOCTYPE div><div>a  b</div>']
  ])('normalizes %s and is idempotent', (input, expected) => {
    expect(minifyXhtml(input)).toBe(expected);
    expect(minifyXhtml(expected)).toBe(expected);
  });
});
