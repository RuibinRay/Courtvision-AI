"""Trade Lab input parsing. Run: cd backend && python -m pytest -q"""
import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "pipeline"))
from fetch_finance import norm, parse_payroll

PAGE = """
<p><strong>2026-27 Salary Cap:</strong> $164,961,000 </p>
<table class="sortable stats_table" id="contracts"><thead><tr>
<th data-stat="player">Player</th><th aria-label="2026-27" data-stat="y1" class="center" >2026-27</th>
<th aria-label="2027-28" data-stat="y2" class="center" >2027-28</th><th data-stat="remain_gtd">Guaranteed</th></tr></thead>
<tbody>
<tr><th scope="row" class="left " data-stat="player" csk="jokicni01" ><a href='/players/j/jokicni01.html'>Nikola Jokić</a></th>
<td class="right " data-stat="y1" csk="59033114" >$59,033,114</td><td class="right salary-pl" data-stat="y2" csk="62841702" >$62,841,702</td>
<td class="right " data-stat="remain_gtd" csk="59033114" >$59,033,114</td></tr>
<tr><th scope="row" class="left " data-stat="player" >Team Totals</th><td class="right " data-stat="y1" csk="59033114" >$59,033,114</td>
<td class="right " data-stat="y2" csk="62841702" >$62,841,702</td><td data-stat="remain_gtd"></td></tr>
</tbody></table>"""


def test_parse_payroll_reads_contracts_options_and_totals():
    players, totals, cap = parse_payroll(PAGE)
    assert cap == 164_961_000
    assert players == [{"bbref": "jokicni01", "name": "Nikola Jokić", "salary": {"2026-27": 59_033_114, "2027-28": 62_841_702},
                        "options": {"2027-28": "player"}, "guaranteed": 59_033_114}]
    assert totals == {"2026-27": 59_033_114, "2027-28": 62_841_702}


def test_norm_matches_names_across_sources():
    assert norm("Nikola Jokić") == norm("Nikola Jokic")
    assert norm("A.J. Green") == norm("AJ Green")
    assert norm("Kevin Porter Jr.") == norm("Kevin Porter")
    assert norm("Ron Holland") == norm("Ronald Holland")
