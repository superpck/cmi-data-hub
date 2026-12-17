import { TestBed } from '@angular/core/testing';
import { PkAlertService, PkToastrService } from 'ngx-pk-ui';
import { vi } from 'vitest';
import { DrgsService } from '../../../services/drgs.service';
import { ExcelService } from '../../../services/excel.service';
import { MainService } from '../../../services/main.service';
import { UploadComponent } from './upload.component';
import { findCharacterIssues, parseCsvRows } from './upload-validation';

describe('UploadComponent detail summary', () => {
  let component: UploadComponent;
  const exportCsv = vi.fn();
  const saveIpd = vi.fn();
  const confirmUpload = vi.fn();
  const showError = vi.fn();
  const toastInfo = vi.fn();
  const toastError = vi.fn();

  beforeEach(async () => {
    exportCsv.mockReset().mockResolvedValue(undefined);
    saveIpd.mockReset().mockResolvedValue({ status: 200 });
    confirmUpload.mockReset().mockResolvedValue(true);
    showError.mockReset();
    toastInfo.mockReset();
    toastError.mockReset();
    await TestBed.configureTestingModule({
      imports: [UploadComponent],
      providers: [
        { provide: DrgsService, useValue: { saveIPD: saveIpd } },
        { provide: ExcelService, useValue: { exportAsExcelFile: exportCsv } },
        { provide: MainService, useValue: { decodeToken: async () => ({}) } },
        { provide: PkAlertService, useValue: { confirm: confirmUpload, error: showError } },
        { provide: PkToastrService, useValue: { info: toastInfo, error: toastError } },
      ],
    }).compileComponents();

    component = TestBed.createComponent(UploadComponent).componentInstance;
  });

  it('counts missing or mismatched HCODEs but accepts either user code', () => {
    component.userInfo.set({ hcode: '01234', hcode9: 'IA0012345' });
    component.dataList = [
      { HCODE: '01234' },
      { HCODE: 'IA0012345' },
      { HCODE: 'other' },
      { HCODE: '' },
      {},
    ];

    expect(component.detailSummary.invalidHcode).toBe(3);
  });

  it('recalculates when user codes change and does not accept an empty code', () => {
    component.dataList = [{ HCODE: '01234' }, { HCODE: '' }];
    // หากไม่มีรหัสหน่วยบริการของผู้ใช้ ยังสรุปจำนวน HCODE ที่ไม่ถูกต้องไม่ได้
    expect(component.detailSummary.invalidHcode).toBeNull();

    component.userInfo.set({ hcode: '01234' });
    expect(component.detailSummary.invalidHcode).toBe(1);

    component.userInfo.set({ hcode9: 'other' });
    expect(component.detailSummary.invalidHcode).toBe(2);
  });

  it('counts and identifies suspect characters in all fields', () => {
    component.userInfo.set({ hcode: '01234' });
    component.dataList = [
      { HCODE: '01234', DRG: '12345', RW: 1, hiddenField: 'back\\slash' },
      { field: 'null\u0000byte' },
      { field: '\u0001\u0008\u000b\u000c\u000e\u001a\u001f' },
      { field: "both ' and \" quotes" },
      { HCODE: '01234', DRG: '12345', RW: 1, field: 'normal\t\n\r' },
    ];

    expect(component.detailSummary.invalidChar).toBe(4);
    expect(component.rowIssueLabels(component.dataList[0])).toEqual(['อักขระ hiddenField: \\']);
    expect(component.rowIssueLabels(component.dataList[1])).toContain('อักขระ field: U+0000');
    expect(component.rowIssueLabels(component.dataList[3])).toContain('อักขระ field: \', "');
    expect(component.rowIssueLabels(component.dataList[4])).toEqual([]);
  });

  it('reports the same DRG, RW and HCODE conditions in summary and row flags', () => {
    component.userInfo.set({ hcode: '01234' });
    component.dataList = [
      { HCODE: 'other', DRG: '', RW: 0 },
      { HCODE: '01234', DRG: '12345', RW: 0 },
    ];

    expect(component.detailSummary.noDrg).toBe(1);
    expect(component.detailSummary.drgRw0).toBe(1);
    expect(component.detailSummary.invalidHcode).toBe(1);
    expect(component.rowIssueLabels(component.dataList[0])).toEqual(['ไม่พบ DRG', 'HCODE ไม่ถูกต้อง']);
    expect(component.rowIssueLabels(component.dataList[1])).toEqual(['มี DRG แต่ RW = 0']);
  });

  it('sends DRG errors but skips rows with an invalid HCODE or suspect characters', async () => {
    component.userInfo.set({ hcode: '01234', hcode9: 'IA0012345' });
    component.dataList = [
      { AN: '1', HCODE: '01234', DRG: '', RW: 0 },
      { AN: '2', HCODE: 'IA0012345', DRG: '12345', RW: 0 },
      { AN: '3', HCODE: '01234', DRG: '12345', RW: 1, ERR: 9 },
      { AN: '4', HCODE: 'other', DRG: '12345', RW: 1 },
      { AN: '5', HCODE: '01234', DRG: '12345', RW: 1, NOTE: "bad'value" },
      { AN: '6', HCODE: 'other', DRG: '12345', RW: 1, NOTE: 'bad\\value' },
    ];
    component.searchText = 'does-not-match';

    expect(component.detailSummary.uploadable).toBe(3);
    expect(component.detailSummary.invalidHcode).toBe(2);
    expect(component.detailSummary.invalidChar).toBe(2);
    await component.upload({});

    expect(confirmUpload).toHaveBeenCalledWith(expect.stringContaining('ข้าม 3 รายการ'));
    expect(saveIpd).toHaveBeenCalledOnce();
    expect(saveIpd.mock.calls[0][0].map((row: { an: string }) => row.an)).toEqual(['1', '2', '3']);
    expect(component.lastUploadResult()).toEqual({ sent: 3, skipped: 3 });
    expect(component.uploadCompleted()).toBe(true);
    expect(component.dataList[0].AN).toBe('1');
  });

  it('does not send when the user has no HCODE or when every row is excluded', async () => {
    component.dataList = [{ AN: '1', HCODE: '01234', NOTE: 'bad\\value' }];

    await component.upload({});
    expect(showError).toHaveBeenCalledWith(expect.stringContaining('ไม่พบรหัสหน่วยบริการ'));
    expect(component.detailSummary.uploadable).toBeNull();

    component.userInfo.set({ hcode: '01234' });
    await component.upload({});
    expect(showError).toHaveBeenCalledWith(expect.stringContaining('ไม่มีข้อมูลที่ผ่านเงื่อนไข'));
    expect(confirmUpload).not.toHaveBeenCalled();
    expect(saveIpd).not.toHaveBeenCalled();
    expect(component.uploadCompleted()).toBe(false);
  });

  it('batches only eligible rows and does not report success when a batch fails', async () => {
    component.userInfo.set({ hcode: '01234' });
    component.dataList = [
      ...Array.from({ length: 101 }, (_, index) => ({ AN: String(index), HCODE: '01234' })),
      { AN: 'excluded', HCODE: 'other' },
    ];
    saveIpd.mockResolvedValueOnce({ status: 200 }).mockResolvedValueOnce({ status: 500, message: 'failed' });

    await component.upload({});

    expect(saveIpd).toHaveBeenCalledTimes(2);
    expect(saveIpd.mock.calls[0][0]).toHaveLength(100);
    expect(saveIpd.mock.calls[1][0]).toHaveLength(1);
    expect(saveIpd.mock.calls[1][0][0].an).toBe('100');
    expect(component.uploadCompleted()).toBe(false);
    expect(component.lastUploadResult()).toBeNull();
    expect(component.uploadError()).toBe('failed');
  });

  it('does not send if the user HCODE changes while confirmation is open', async () => {
    component.userInfo.set({ hcode: '01234' });
    component.dataList = [{ AN: '1', HCODE: '01234' }];
    let confirm: ((value: boolean) => void) | undefined;
    confirmUpload.mockImplementationOnce(() => new Promise<boolean>(resolve => { confirm = resolve; }));

    const pending = component.upload({});
    component.userInfo.set({ hcode: 'other' });
    confirm?.(true);
    await pending;

    expect(saveIpd).not.toHaveBeenCalled();
    expect(showError).toHaveBeenCalledWith(expect.stringContaining('เปลี่ยนแปลง'));
  });

  it('does not send when confirmation is cancelled', async () => {
    component.userInfo.set({ hcode: '01234' });
    component.dataList = [{ AN: '1', HCODE: '01234' }];
    confirmUpload.mockResolvedValueOnce(false);

    await component.upload({});

    expect(saveIpd).not.toHaveBeenCalled();
    expect(component.uploadCompleted()).toBe(false);
  });

  it('excludes characters detected before the worker converted the row', async () => {
    // จำลองผลจาก worker ที่พบเครื่องหมายคำพูดในค่าต้นฉบับก่อนถูกลบ
    let receive: ((event: MessageEvent) => void) | undefined;
    vi.stubGlobal('Worker', class {
      set onmessage(handler: (event: MessageEvent) => void) { receive = handler; }
      set onerror(_handler: (event: ErrorEvent) => void) {}
      terminate() {}
    });

    try {
      await component.ngOnInit();
      receive?.(new MessageEvent('message', { data: {
        type: 'success',
        dataList: [
          { AN: '1', HCODE: '01234', NOTE: 'quoted text' },
          { AN: '2', HCODE: '01234', NOTE: 'normal' },
        ],
        characterIssues: [[{ field: 'NOTE', characters: ['"'] }], []],
        sumMonthly: [],
      } }));
      component.userInfo.set({ hcode: '01234' });
      expect(component.detailSummary.uploadable).toBe(1);

      await component.upload({});

      expect(saveIpd.mock.calls[0][0].map((row: { an: string }) => row.an)).toEqual(['2']);
      expect(component.lastUploadResult()).toEqual({ sent: 1, skipped: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens only the rows matching each summary count and resets pagination', () => {
    component.userInfo.set({ hcode: '01234' });
    const rows = [
      { AN: '1', HCODE: 'other', DRG: '', RW: 0 },
      { AN: '2', HCODE: '01234', DRG: '12345', RW: 0 },
      { AN: '3', HCODE: '01234', DRG: '12345', RW: 1, hidden: "bad'value" },
      { AN: '4', HCODE: '01234', DRG: '12345', RW: 1 },
    ];
    component.dataList = rows;
    const dialog = document.createElement('dialog');
    dialog.showModal = vi.fn();
    const checks = [
      { type: 'noDrg' as const, expected: rows[0], count: component.detailSummary.noDrg },
      { type: 'drgRw0' as const, expected: rows[1], count: component.detailSummary.drgRw0 },
      { type: 'invalidChar' as const, expected: rows[2], count: component.detailSummary.invalidChar },
      { type: 'invalidHcode' as const, expected: rows[0], count: component.detailSummary.invalidHcode },
    ];

    for (const check of checks) {
      component.issuePage.set(2);
      component.showIssueList(check.type, dialog);
      expect(component.issueRows()).toEqual([check.expected]);
      expect(component.issueRows().length).toBe(check.count);
      expect(component.issuePage()).toBe(1);
    }
    expect(dialog.showModal).toHaveBeenCalledTimes(4);
  });

  it('opens the selected error list from its summary button', async () => {
    // จำลอง ResizeObserver ที่คอมโพเนนต์แท็บใช้ แต่ไม่มีในสภาพแวดล้อมทดสอบ
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    try {
      const fixture = TestBed.createComponent(UploadComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      const instance = fixture.componentInstance;
      instance.userInfo.set({ hcode: '01234' });
      instance.dataList = [
        { AN: 'issue-1', HCODE: '01234', DRG: '', RW: 0, DATEADM: '2026-01-01', DATEDSC: '2026-01-02' },
        { AN: 'valid-2', HCODE: '01234', DRG: '12345', RW: 1, DATEADM: '2026-01-01', DATEDSC: '2026-01-02' },
        { AN: 'excluded-3', HCODE: 'other', DRG: '12345', RW: 1, DATEADM: '2026-01-01', DATEDSC: '2026-01-02' },
      ];
      fixture.detectChanges();
      const dialog: HTMLDialogElement = fixture.nativeElement.querySelector('dialog');
      dialog.showModal = vi.fn();
      const button: HTMLButtonElement = fixture.nativeElement.querySelector('button[aria-label="ดูรายการไม่พบ DRG 1 รายการ"]');

      button.click();
      fixture.detectChanges();

      expect(dialog.showModal).toHaveBeenCalledOnce();
      expect(dialog.textContent).toContain('issue-1');
      expect(dialog.textContent).not.toContain('valid-2');
      const uploadButton: HTMLButtonElement = fixture.nativeElement.querySelector('button[aria-describedby="upload-conditions"]');
      const conditions: HTMLElement = fixture.nativeElement.querySelector('#upload-conditions');
      expect(uploadButton.disabled).toBe(false);
      expect(conditions.textContent).toContain('ส่งได้ 2 รายการ');
      expect(conditions.textContent).toContain('ข้าม 1 รายการ');
      expect(conditions.textContent).toContain('ข้อผิดพลาด DRG');
      instance.userInfo.set({});
      fixture.detectChanges();
      expect(uploadButton.disabled).toBe(true);
      expect(conditions.textContent).toContain('ไม่พบรหัสหน่วยบริการผู้ใช้');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows the fields and values of the selected row in the detail modal', async () => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    try {
      const fixture = TestBed.createComponent(UploadComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      const instance = fixture.componentInstance;
      instance.userInfo.set({ hcode: '01234' });
      // จำลองข้อมูลจากหลายไฟล์ที่มีคอลัมน์ต่างกันและไม่มี AN
      instance.dataList = [
        { HCODE: '01234', HN: 'first', DATEADM: '2026-01-01', DATEIN1: '20260102', UPDATE: 'first update', FIELD_A: 'value A' },
        { HCODE: '01234', HN: 'second', DATEADM: '2026-02-01', FIELD_B: 'value B' },
      ];
      fixture.detectChanges();
      const buttons: NodeListOf<HTMLButtonElement> = fixture.nativeElement.querySelectorAll('button[aria-label="ดูรายละเอียด"]');
      expect(buttons.length).toBe(2);

      buttons[0].click();
      fixture.detectChanges();
      let table: HTMLTableElement = fixture.nativeElement.querySelector('pk-modal table');
      expect(table.textContent).toContain('FIELD_A');
      expect(table.textContent).toContain('value A');
      expect(table.textContent).toContain('20260102');
      expect(table.textContent).toContain('first update');
      expect(table.textContent).not.toContain('FIELD_B');

      instance.modalDetail.set(false);
      fixture.detectChanges();
      buttons[1].click();
      fixture.detectChanges();
      table = fixture.nativeElement.querySelector('pk-modal table');
      expect(table.textContent).toContain('FIELD_B');
      expect(table.textContent).toContain('value B');
      expect(table.textContent).not.toContain('FIELD_A');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('exports all matching rows rather than only the current page', async () => {
    component.userInfo.set({ hcode: '01234' });
    // ใช้ 26 รายการเพื่อให้มีหน้าที่สอง และตรวจว่าค่าที่อาจเป็นสูตรถูกป้องกัน
    component.dataList = Array.from({ length: 26 }, (_, index) => ({
      HCODE: '01234', AN: index === 0 ? '=1+1' : String(index),
      HN: 'H1', DRG: '', RW: 0, hidden: "bad'value",
    }));
    const dialog = document.createElement('dialog');
    dialog.showModal = vi.fn();
    component.showIssueList('noDrg', dialog);
    component.issuePage.set(2);
    expect(component.paginatedIssueRows()).toHaveLength(1);

    await component.exportIssueList();

    expect(exportCsv).toHaveBeenCalledOnce();
    const [exported, filename, suffix, format] = exportCsv.mock.calls[0];
    expect(exported).toHaveLength(26);
    expect(exported[0].AN).toBe("'=1+1");
    expect(exported[0].hidden).toBe("bad'value");
    expect(exported[0]['ข้อผิดพลาดที่ตรวจพบ']).toBe("ไม่พบ DRG; อักขระ hidden: '");
    expect(Object.keys(exported[0])).toEqual([
      'HCODE', 'AN', 'HN', 'DRG', 'RW', 'hidden', 'ข้อผิดพลาดที่ตรวจพบ',
    ]);
    expect([filename, suffix, format]).toEqual(['upload_noDrg', '', 'csv']);
    expect(component.issueExporting()).toBe(false);
  });

  it('finds literal quotes and control characters in CSV values before conversion', () => {
    // เครื่องหมายคำพูดที่เป็นส่วนหนึ่งของข้อมูลต้องตรวจพบ แต่ตัวครอบฟิลด์ CSV ไม่ใช่ข้อผิดพลาด
    const [headers, values] = parseCsvRows(
      'AN,RW,NOTE\r\n"123","0\'","quoted ""text"", value\u0000"\r\n'
    );
    const row = Object.fromEntries(headers.map((field, index) => [field, values[index]]));

    expect(findCharacterIssues(row)).toEqual([
      { field: 'RW', characters: ["'"] },
      { field: 'NOTE', characters: ['"', 'U+0000'] },
    ]);
  });

  it('retains character flags from the original CSV after worker conversions', async () => {
    // จำลองการรับและส่งข้อความของ worker เพื่อตรวจผลก่อนและหลังแปลงข้อมูล
    let listener: EventListener | undefined;
    vi.stubGlobal('addEventListener', (_type: string, callback: EventListener) => {
      listener = callback;
    });
    const result = new Promise<{ type: string; characterIssues: unknown; dataList: { NOTE: string }[] }>(
      (resolve) => vi.stubGlobal('postMessage', resolve)
    );

    try {
      await import('./csv.worker');
      const file = new File([
        'AN,RW,NOTE\r\n123,0\',\"quoted \"\"text\"\", value\"\r\n456,1,normal,extra\'\r\n',
      ], 'test.csv');
      expect(listener).toBeDefined();
      listener?.(new MessageEvent('message', { data: { type: 'parse', file } }));
      const message = await result;

      expect(message.type).toBe('success');
      expect(message.characterIssues).toEqual([
        [
          { field: 'RW', characters: ["'"] },
          { field: 'NOTE', characters: ['"'] },
        ],
        [{ field: 'คอลัมน์ที่ 4 (ไม่มีชื่อ)', characters: ["'"] }],
      ]);
      expect(message.dataList[0].NOTE).toBe('quoted text, value');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
