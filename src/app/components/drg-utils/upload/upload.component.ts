import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  OnDestroy,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CommonModule, DecimalPipe } from '@angular/common';
import {
  PkAlertService, PkDatePipe, PkExportButton, PkIcon, PkModal,
  PkModalBody, PkModalFooter, PkModalHeader,
  PkTabsModule, PkToastrService, PkTooltip
} from 'ngx-pk-ui';
import dayjs from 'dayjs';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import { DrgsService } from '../../../services/drgs.service';
import { MainService } from '../../../services/main.service';
import { ExcelService } from '../../../services/excel.service';
import { type CharacterIssue, findCharacterIssues } from './upload-validation';

const problematicCharacters = /[\\\x00-\x08\x0B-\x0C\x0E-\x1F]/g;
type IssueType = 'noDrg' | 'drgRw0' | 'invalidChar' | 'invalidHcode';

const issueTitles: Record<IssueType, string> = {
  noDrg: 'ไม่พบ DRG',
  drgRw0: 'มี DRG แต่ RW = 0',
  invalidChar: 'มีอักขระที่ต้องตรวจสอบ',
  invalidHcode: 'HCODE ไม่ถูกต้อง',
};

@Component({
  selector: 'app-upload',
  imports: [
    CommonModule,
    FormsModule, DecimalPipe, PkDatePipe,
    PkIcon, PkModal, PkModalHeader,
    PkModalBody, PkModalFooter, PkTabsModule,
    PkExportButton, PkTooltip
  ],
  templateUrl: './upload.component.html',
  styleUrls: ['./upload.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UploadComponent implements OnInit, AfterViewInit, OnDestroy {
  private drgsService = inject(DrgsService);
  private mainService = inject(MainService);
  private excel = inject(ExcelService);
  private cdr = inject(ChangeDetectorRef);
  private toastr = inject(PkToastrService);
  private alert = inject(PkAlertService);
  private worker?: Worker;

  chartContainer = viewChild<ElementRef>('chartContainer');
  chartContainer2 = viewChild<ElementRef>('chartContainer2');
  fileUploadInput = viewChild<ElementRef>('fileUploadInput');
  private chartInstance: echarts.ECharts | null = null;
  private chartInstance2: echarts.ECharts | null = null;

  protected dateNow = dayjs().format('YYYY-MM-DD');
  protected startRelease = "2027-01-01";

  /** ติดตามความพร้อมของข้อมูลและพื้นที่แสดงผลเพื่อสร้างกราฟในแท็บสรุป */
  constructor() {
    // สร้างกราฟเมื่อข้อมูล พื้นที่แสดงผล และแท็บสรุปพร้อม
    effect(() => {
      const container = this.chartContainer()?.nativeElement;
      const container2 = this.chartContainer2()?.nativeElement;
      const data = this.chartData();
      const data2 = this.referInChartData();
      const tab = this.activeTab();
      
      if (container && data && tab === 'summary') {
        setTimeout(() => this.initChart(), 100);
      }
      
      if (container2 && data2 && tab === 'summary') {
        setTimeout(() => this.initReferInChart(), 100);
      }
    });
  }

  userInfo = signal<any>({});
  loading = signal(false);
  activeTab = signal('upload');
  activeStatsTab = signal('overview');
  uploadProgress = signal(0);
  uploadStatus = signal('');
  uploadError = signal('');
  uploadCompleted = signal(false);
  lastUploadResult = signal<{ sent: number; skipped: number } | null>(null);
  modalDetail = signal(false);
  modalList = signal(false);
  modalDuplicateAN = signal(false);
  readonly issueType = signal<IssueType>('noDrg');
  readonly issueRows = signal<Record<string, unknown>[]>([]);
  readonly issuePage = signal(1);
  readonly issueExporting = signal(false);
  /** ชื่อรายการตามประเภทข้อผิดพลาดที่เลือก */
  readonly issueTitle = computed(() => issueTitles[this.issueType()]);
  /** จำนวนหน้าของรายการข้อผิดพลาด โดยแสดงหน้าละ 25 รายการ */
  readonly issueTotalPages = computed(() => Math.max(1, Math.ceil(this.issueRows().length / 25)));
  /** รายการข้อผิดพลาดเฉพาะหน้าปัจจุบัน */
  readonly paginatedIssueRows = computed(() => {
    const start = (this.issuePage() - 1) * 25;
    return this.issueRows().slice(start, start + 25);
  });
  sendingRows = 100;
  appendMode = false;
  private processingFiles = 0;
  private totalFilesToProcess = 0;
  private accumulatedDataList: any[] = [];
  private accumulatedSumMonthly: any[] = [];
  private seenANs = new Set<string>();
  duplicateANs = signal<{an: string; skippedCount: number}[]>([]);
  private duplicateMap = new Map<string, number>();

  // Stats signals
  stats = signal({
    totalCases: 0,
    casesWithAdjrw0: 0,
    totalAdjrw: 0,
    cmi: 0,
    totalAmount: 0,
    totalPerCase: 0,
    totalPerAdjrw: 0,
    totalPerActlos: 0,
    sumLosMinusLeaveday: 0,
    avgActlosPerCase: 0,
    activeBed: 0,
    totalDays: 0,
    percentExceedWtlos: 0,
    percentExceedOT: 0,
    totalDeath: 0,
    totalDeathRate: 0,
    strokeRefer: 0,
    strokeNoRefer: 0,
    strokeTotal: 0,
    strokeRtpaWithin3h: 0,
    strokeRtpaWithin4h: 0,
    strokeRtpaWithin6h: 0,
    strokeRtpaWithin12h: 0,
    strokeRtpaWithin24h: 0,
    strokeRtpaOver24h: 0,
    strokeTotalAmount: 0,
    strokeTotalAdjrw: 0,
    strokeAvgLos: 0,
    strokeAvgAmount: 0,
    strokeAmountPerAdjrw: 0,
    strokeDeath: 0,
    strokeDeathRate: 0,
    strokeCmi: 0,
    appendicitisTotal: 0,
    appendicitisWithin24h: 0,
    appendicitis24to48h: 0,
    appendicitisOver48h: 0,
    appendicitisTotalAmount: 0,
    appendicitisTotalAdjrw: 0,
    appendicitisAvgLos: 0,
    appendicitisAvgAmount: 0,
    appendicitisAmountPerAdjrw: 0,
    appendicitisDeath: 0,
    appendicitisDeathRate: 0,
    appendicitisCmi: 0,
    deliveryTotal: 0,
    deliveryNormal: 0,
    deliveryCesarean: 0,
    deliveryCesareanEmergency: 0,
    deliveryOther: 0,
    deliveryDeath: 0,
    deliverySingleLive: 0,
    deliverySingleStillbirth: 0,
    deliveryTwinsBothLive: 0,
    deliveryTwinsOneLiveOneStillbirth: 0,
    deliveryTotalAmount: 0,
    deliveryTotalAdjrw: 0,
    deliveryAvgLos: 0,
    deliveryAvgAmount: 0,
    deliveryAmountPerAdjrw: 0,
    deliveryDeathRate: 0,
    deliveryCmi: 0,
    maternalDeath: 0,
    sepsisTotal: 0,
    sepsisDeath: 0,
    sepsisDeathRate: 0,
    sepsisTotalLos: 0,
    sepsisAvgLos: 0,
    sepsisTotalAmount: 0,
    sepsisAvgAmount: 0,
    sepsisTotalAdjrw: 0,
    sepsisCmi: 0,
    amiTotal: 0,
    amiWithPCI: 0,
    amiWithCABG: 0,
    amiWithPciCabgWithin24h: 0,
    amiDeath: 0,
    amiDeathRate: 0,
    amiAvgLos: 0,
    amiAvgAmount: 0,
    amiCmi: 0,
    hipFxTotal: 0,
    hipFxWithSurgery: 0,
    hipFxSurgeryWithin48h: 0,
    hipFxSurgeryWithin72h: 0,
    hipFxSurgeryAfter72h: 0,
    hipFxDeath: 0,
    hipFxDeathRate: 0,
    hipFxAvgLos: 0,
    hipFxAvgAmount: 0,
    hipFxCmi: 0,
  });

  chartData = signal<any>(null);
  referInChartData = signal<any>(null);

  data: any[] = [];
  dataList: any[] = [];
  dataShow: any[] = [];
  sumMonthly = signal<any[]>([]);
  currentRow: any = {};
  structure: string[] = [];
  lineNo = 0;
  reccount = 0;
  recno = 0;
  currentShow = '';
  showTitle = '';
  searchText = '';

  readonly pageSizeOptions = [10, 20, 50];

  currentPageSummary = 1;
  itemsPerPageSummary = 10;
  currentPageDetail = 1;
  itemsPerPageDetail = 10;
  currentPageModal = 1;
  itemsPerPageModal = 10;

  readonly thMonthAbbr = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
    'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

  /** คืนข้อมูลสรุปรายเดือนเฉพาะหน้าปัจจุบัน */
  get paginatedSummary(): any[] {
    const start = (this.currentPageSummary - 1) * +this.itemsPerPageSummary;
    return this.sumMonthly().slice(start, start + +this.itemsPerPageSummary);
  }
  /** คำนวณจำนวนหน้าของข้อมูลสรุปรายเดือน */
  get totalPagesSummary(): number {
    return Math.ceil(this.sumMonthly().length / +this.itemsPerPageSummary);
  }
  private detailSummaryCache?: {
    list: any[];
    length: number;
    hcode: string;
    hcode9: string;
    value: {
      total: number; noDrg: number; drgRw0: number; invalidChar: number;
      invalidHcode: number | null; uploadable: number | null;
    };
  };
  private readonly characterIssuesByRow = new WeakMap<object, CharacterIssue[]>();

  /** ตรวจ DRG, RW, HCODE และอักขระที่ต้องตรวจสอบของข้อมูลแต่ละรายการ */
  private getRowIssues(row: Record<string, unknown>, validHcodes: Set<string>) {
    const noDrg = !row['DRG'];
    const hcode = String(row['HCODE'] ?? '').trim();
    return {
      noDrg,
      drgRw0: !noDrg && !(Number(row['RW']) > 0),
      invalidHcode: validHcodes.size > 0 && !validHcodes.has(hcode),
      characters: this.characterIssuesByRow.get(row) ?? findCharacterIssues(row),
    };
  }

  /** รวบรวมรหัสหน่วยบริการที่ไม่ว่างจากข้อมูลผู้ใช้ */
  private getValidHcodes(): Set<string> {
    const user = this.userInfo();
    return new Set([
      String(user?.hcode ?? '').trim(),
      String(user?.hcode9 ?? '').trim(),
    ].filter(Boolean));
  }

  /** แปลงผลตรวจแต่ละรายการเป็นข้อความสำหรับแสดงผลและส่งออก */
  rowIssueLabels(row: Record<string, unknown>): string[] {
    const issues = this.getRowIssues(row, this.getValidHcodes());
    const labels: string[] = [];
    if (issues.noDrg) labels.push('ไม่พบ DRG');
    if (issues.drgRw0) labels.push('มี DRG แต่ RW = 0');
    if (issues.invalidHcode) labels.push('HCODE ไม่ถูกต้อง');
    for (const issue of issues.characters) {
      labels.push(`อักขระ ${issue.field}: ${issue.characters.join(', ')}`);
    }
    return labels;
  }

  /** กรองรายการตามประเภทข้อผิดพลาดและเปิดหน้าต่างแสดงผล */
  showIssueList(type: IssueType, dialog: HTMLDialogElement): void {
    const validHcodes = this.getValidHcodes();
    const rows = this.dataList.filter(row => {
      const issues = this.getRowIssues(row, validHcodes);
      return type === 'invalidChar' ? issues.characters.length > 0 : issues[type];
    });
    if (!rows.length) return;
    this.issueType.set(type);
    this.issueRows.set(rows);
    this.issuePage.set(1);
    dialog.showModal();
  }

  /** ส่งออกรายการข้อผิดพลาดทุกหน้าเป็น CSV และป้องกันค่าที่อาจถูกตีความเป็นสูตร */
  async exportIssueList(): Promise<void> {
    this.issueExporting.set(true);
    try {
      /** เติมเครื่องหมายอัญประกาศเดี่ยวหน้าข้อความที่อาจถูกตีความเป็นสูตร */
      const safeCsvText = (value: string): string =>
        /^(?:[\t\r\n]|[\s\x00-\x1F]*[=+\-@])/.test(value) ? `'${value}` : value;
      const headers = new Map<string, string>();
      const usedHeaders = new Set(['ข้อผิดพลาดที่ตรวจพบ']);
      for (const row of this.issueRows()) {
        for (const key of Object.keys(row)) {
          if (headers.has(key)) continue;
          let header = safeCsvText(key);
          while (usedHeaders.has(header)) header = `'${header}`;
          headers.set(key, header);
          usedHeaders.add(header);
        }
      }
      const rows = this.issueRows().map(row => {
        const values = Object.fromEntries(Object.entries(row).map(([key, value]) => [
          headers.get(key)!,
          typeof value === 'string' ? safeCsvText(value) : value,
        ]));
        return { ...values, 'ข้อผิดพลาดที่ตรวจพบ': this.rowIssueLabels(row).join('; ') };
      });
      await this.excel.exportAsExcelFile(rows, `upload_${this.issueType()}`, '', 'csv');
    } catch (error) {
      console.error('Failed to export issue list:', error);
      this.toastr.error('ไม่สามารถส่งออกข้อมูลได้ กรุณาลองอีกครั้ง', 'ส่งออกไม่สำเร็จ');
    } finally {
      this.issueExporting.set(false);
    }
  }

  /** สรุปจำนวนข้อผิดพลาด โดยใช้ผลเดิมเมื่ออ้างอิงรายการ จำนวนรายการ และรหัสหน่วยบริการไม่เปลี่ยน */
  get detailSummary() {
    const list = this.dataList;
    const user = this.userInfo();
    const hcode = String(user?.hcode ?? '').trim();
    const hcode9 = String(user?.hcode9 ?? '').trim();
    const cache = this.detailSummaryCache;
    if (cache && cache.list === list && cache.length === list.length &&
        cache.hcode === hcode && cache.hcode9 === hcode9) return cache.value;

    const validHcodes = this.getValidHcodes();
    const value = {
      total: list.length, noDrg: 0, drgRw0: 0, invalidChar: 0,
      invalidHcode: validHcodes.size > 0 ? 0 : null,
      uploadable: validHcodes.size > 0 ? 0 : null,
    };
    for (const row of list) {
      const issues = this.getRowIssues(row, validHcodes);
      if (issues.noDrg) value.noDrg++;
      if (issues.drgRw0) value.drgRw0++;
      if (issues.characters.length) value.invalidChar++;
      if (value.invalidHcode !== null && issues.invalidHcode) value.invalidHcode++;
      if (value.uploadable !== null && !issues.invalidHcode && !issues.characters.length) value.uploadable++;
    }
    this.detailSummaryCache = { list, length: list.length, hcode, hcode9, value };
    return value;
  }

  /** ค้นหารายการจาก HN, AN, DRG, PDX หรือ SDX */
  get filteredDetail(): any[] {
    if (!this.searchText) return this.dataList;
    const q = this.searchText.toLowerCase();
    return this.dataList.filter((row) =>
      [row.HN, row.AN, row.DRG, row.PDX, row.SDX].some(
        (v) => v && String(v).toLowerCase().includes(q)
      )
    );
  }
  /** คืนรายการที่ผ่านการค้นหาเฉพาะหน้าปัจจุบัน */
  get paginatedDetail(): any[] {
    const start = (this.currentPageDetail - 1) * +this.itemsPerPageDetail;
    return this.filteredDetail.slice(start, start + +this.itemsPerPageDetail);
  }
  /** คำนวณจำนวนหน้าของรายการที่ผ่านการค้นหา */
  get totalPagesDetail(): number {
    return Math.ceil(this.filteredDetail.length / +this.itemsPerPageDetail);
  }
  /** คืนรายการในหน้าต่างรายละเอียดเฉพาะหน้าปัจจุบัน */
  get paginatedModal(): any[] {
    const start = (this.currentPageModal - 1) * +this.itemsPerPageModal;
    return this.dataShow.slice(start, start + +this.itemsPerPageModal);
  }
  /** คำนวณจำนวนหน้าของรายการในหน้าต่างรายละเอียด */
  get totalPagesModal(): number {
    return Math.ceil(this.dataShow.length / +this.itemsPerPageModal);
  }

  /** เปลี่ยนหน้าของตารางรายละเอียดเมื่อเลขหน้าอยู่ในช่วงที่ใช้ได้ */
  setPageDetail(page: number): void {
    if (page >= 1 && page <= this.totalPagesDetail) this.currentPageDetail = page;
    this.cdr.markForCheck();
  }
  /** เปลี่ยนหน้าของรายการในหน้าต่างรายละเอียดเมื่อเลขหน้าอยู่ในช่วงที่ใช้ได้ */
  setPageModal(page: number): void {
    if (page >= 1 && page <= this.totalPagesModal) this.currentPageModal = page;
    this.cdr.markForCheck();
  }

  /** โหลดข้อมูลผู้ใช้และตั้งค่า worker สำหรับประมวลผลไฟล์ CSV */
  async ngOnInit(): Promise<void> {
    const info = await this.mainService.decodeToken();
    this.userInfo.set(info ?? {});
    
    // Initialize Web Worker for CSV processing
    if (typeof Worker !== 'undefined') {
      this.worker = new Worker(new URL('./csv.worker', import.meta.url), { type: 'module' });
      /** รวมผลจาก worker ตรวจข้อมูลซ้ำ และอัปเดตสถานะการอ่านไฟล์ */
      this.worker.onmessage = ({ data }) => {
        if (data.type === 'success') {
          this.processingFiles++;
          
          // Accumulate data from this file, skipping duplicates
          for (const [index, row] of data.dataList.entries()) {
            this.characterIssuesByRow.set(row, data.characterIssues[index]);
            const an = row.AN;
            if (!an) {
              // No AN, add anyway
              this.accumulatedDataList.push(row);
            } else if (this.seenANs.has(an)) {
              // Duplicate AN, skip and track
              this.duplicateMap.set(an, (this.duplicateMap.get(an) || 0) + 1);
            } else {
              // First occurrence, add and track
              this.seenANs.add(an);
              this.accumulatedDataList.push(row);
            }
          }
          
          // Merge sumMonthly data
          for (const monthData of data.sumMonthly) {
            const existingIdx = this.accumulatedSumMonthly.findIndex(m => m.monthly === monthData.monthly);
            if (existingIdx < 0) {
              this.accumulatedSumMonthly.push({ ...monthData });
            } else {
              // Merge monthly statistics
              const existing = this.accumulatedSumMonthly[existingIdx];
              this.accumulatedSumMonthly[existingIdx] = {
                monthly: existing.monthly,
                txtMonth: existing.txtMonth,
                cases: existing.cases + monthData.cases,
                rw: existing.rw + monthData.rw,
                rw0: existing.rw0 + monthData.rw0,
                adjrw: existing.adjrw + monthData.adjrw,
                cmi: existing.adjrw / ((existing.cases - existing.rw0) <= 0 ? 1 : existing.cases - existing.rw0),
                refer: existing.refer + monthData.refer,
                referRw0: existing.referRw0 + monthData.referRw0,
                referAdjrw: existing.referAdjrw + monthData.referAdjrw,
                referCMI: existing.referAdjrw / ((existing.refer - existing.referRw0) <= 0 ? 1 : existing.refer - existing.referRw0),
                dead: existing.dead + monthData.dead,
                deadRw0: existing.deadRw0 + monthData.deadRw0,
                deadAdjrw: existing.deadAdjrw + monthData.deadAdjrw,
                deadCMI: existing.deadAdjrw / ((existing.dead - existing.deadRw0) <= 0 ? 1 : existing.dead - existing.deadRw0),
                sent: false,
              };
            }
          }
          
          // Check if all files are processed
          if (this.processingFiles >= this.totalFilesToProcess) {
            this.dataList = this.accumulatedDataList;
            this.sumMonthly.set([...this.accumulatedSumMonthly].sort((a, b) => a.monthly.localeCompare(b.monthly)));
            this.lineNo = this.dataList.length;
            
            // Prepare duplicate ANs summary
            const duplicates: {an: string; skippedCount: number}[] = [];
            for (const [an, count] of this.duplicateMap.entries()) {
              duplicates.push({ an, skippedCount: count });
            }
            duplicates.sort((a, b) => b.skippedCount - a.skippedCount);
            this.duplicateANs.set(duplicates);
            
            // Show alert if duplicates found
            if (duplicates.length > 0) {
              const totalSkipped = duplicates.reduce((sum, d) => sum + d.skippedCount, 0);
              this.toastr.warning(
                `ข้ามข้อมูล AN ซ้ำ ${duplicates.length} รายการ (รวม ${totalSkipped} records ที่ไม่ได้นำเข้า)`,
                'ข้อมูลซ้ำ',
                { duration: 8000 }
              );
            }
            
            // Calculate stats and prepare chart data
            this.calculateStats();
            this.prepareChartData();
            this.prepareReferInChartData();
            
            this.loading.set(false);
            this.activeTab.set('summary');
            this.uploadStatus.set('');
            
            // Reset counters
            this.processingFiles = 0;
            this.totalFilesToProcess = 0;
            this.accumulatedDataList = [];
            this.accumulatedSumMonthly = [];
            this.appendMode = false;
            // Note: Don't reset seenANs and duplicateMap here to keep tracking across batches
            
            this.cdr.markForCheck();
          } else {
            // Update progress
            const progress = Math.round((this.processingFiles / this.totalFilesToProcess) * 100);
            this.uploadStatus.set(`กำลังประมวลผลไฟล์ ${this.processingFiles}/${this.totalFilesToProcess} (${progress}%)`);
            this.cdr.markForCheck();
          }
        } else if (data.type === 'error') {
          this.loading.set(false);
          this.uploadStatus.set('');
          this.processingFiles = 0;
          this.totalFilesToProcess = 0;
          this.accumulatedDataList = [];
          this.accumulatedSumMonthly = [];
          this.alert.error(data.error || 'เกิดข้อผิดพลาดในการอ่านไฟล์');
          this.cdr.markForCheck();
        } else if (data.type === 'progress') {
          // Optional: show progress if needed
        }
      };
      /** แจ้งข้อผิดพลาดเมื่อ worker ประมวลผลไม่สำเร็จ */
      this.worker.onerror = (error) => {
        console.error('Worker error:', error);
        this.loading.set(false);
        this.alert.error('เกิดข้อผิดพลาดในการประมวลผลข้อมูล');
        this.cdr.markForCheck();
      };
    }
    
    this.cdr.markForCheck();
  }

  /** รอให้ effect สร้างกราฟเมื่อข้อมูลและพื้นที่แสดงผลพร้อม */
  ngAfterViewInit(): void {
    // Chart will be initialized when data is loaded
  }

  /** หยุด worker เมื่อคอมโพเนนต์ถูกทำลาย */
  ngOnDestroy(): void {
    this.worker?.terminate();
  }

  /**
   * ลบแบ็กสแลชและอักขระควบคุม ASCII ยกเว้น tab, CR และ LF ก่อนส่งข้อมูล
   * ค่าที่ไม่ใช่ข้อความจะถูกส่งคืนโดยไม่เปลี่ยนแปลง
   */
  private sanitizeValue(value: any): any {
    if (typeof value !== 'string') return value;
    
    return value.replace(problematicCharacters, '');
  }

  /** ส่งเฉพาะรายการที่รหัสหน่วยบริการถูกต้องและไม่มีอักขระที่ต้องตรวจสอบ */
  async upload(item: any): Promise<void> {
    if (this.dataList.length === 0) {
      this.alert.error('ไม่มีข้อมูลในหน้านี้');
      return;
    }
    const dataList = this.dataList;
    const originalCount = dataList.length;
    const validHcodes = this.getValidHcodes();
    if (!validHcodes.size) {
      this.alert.error('ไม่พบรหัสหน่วยบริการของผู้ใช้ จึงไม่สามารถตรวจสอบข้อมูลก่อนส่งได้');
      return;
    }
    const uploadableRows = dataList.filter(row => {
      const issues = this.getRowIssues(row, validHcodes);
      return !issues.invalidHcode && issues.characters.length === 0;
    });
    if (!uploadableRows.length) {
      this.alert.error('ไม่มีข้อมูลที่ผ่านเงื่อนไขสำหรับส่ง กรุณาตรวจสอบ HCODE และอักขระที่ต้องตรวจสอบ');
      return;
    }
    const skipped = originalCount - uploadableRows.length;
    const answer = await this.alert.confirm(
      `ยืนยันการส่งข้อมูล ${uploadableRows.length.toLocaleString()} รายการ โดยข้าม ${skipped.toLocaleString()} รายการ?`
    );
    if (!answer) return;
    const currentHcodes = this.getValidHcodes();
    if (this.dataList !== dataList || this.dataList.length !== originalCount ||
        currentHcodes.size !== validHcodes.size || [...validHcodes].some(code => !currentHcodes.has(code))) {
      this.alert.error('ข้อมูลหรือรหัสหน่วยบริการเปลี่ยนแปลง กรุณาตรวจสอบและยืนยันการส่งอีกครั้ง');
      return;
    }

    this.toastr.info('กำลังส่งข้อมูลไปยังระบบ CMI Data Hub...', 'โปรดรอ');
    try {
      this.loading.set(true);
      this.uploadProgress.set(0);
      this.uploadStatus.set('กำลังเตรียมข้อมูล...');
      this.uploadError.set('');
      const rows = JSON.parse(JSON.stringify(uploadableRows));
      const upd = dayjs().format('YYYY-MM-DD HH:mm:ss');
      const totalRows = rows.length;
      const timesSend = Math.ceil(rows.length / this.sendingRows);
      for (let i = 0; i < timesSend; i++) {
        const batch = rows.slice(i * this.sendingRows, (i + 1) * this.sendingRows);
        for (let row of batch) {
          delete row.SDX;

          for (const key in row) {
            const columnName = key.toLowerCase();
            if (key != columnName) {
              row[columnName] = row[key];
              delete row[key];
            }
            // Sanitize string values to remove problematic control characters
            row[columnName] = this.sanitizeValue(row[columnName]);
          }
          row.upd = upd;
          row.source = 'datahub';
        }
        const sentRows = Math.min((i + 1) * this.sendingRows, totalRows);
        this.uploadStatus.set(`กำลังส่งข้อมูล ${sentRows.toLocaleString()}/${totalRows.toLocaleString()} รายการ`);
        const result = await this.drgsService.saveIPD(batch);
        if (result?.status === 200) {
          // this.toastr.success('uploaded successfully', `Batch ${i + 1}/${timesSend}`);
          const progress = Math.round(((i + 1) / timesSend) * 100);
          this.uploadProgress.set(progress);
          this.cdr.markForCheck();
        } else {
          this.toastr.error(JSON.stringify(result), `Batch ${i + 1}/${timesSend} failed to upload:`);
          const errorMsg = result?.message || result?.error?.message || `เกิดข้อผิดพลาดในการส่งข้อมูลในชุดที่ ${i + 1}`;
          this.uploadError.set(errorMsg);
          this.alert.error(errorMsg);
          this.loading.set(false);
          this.uploadProgress.set(0);
          this.uploadStatus.set('');
          return;
        }
      }
      this.uploadStatus.set(`ส่งข้อมูลที่ผ่านเงื่อนไขสำเร็จ ${totalRows.toLocaleString()} รายการ (ข้าม ${skipped.toLocaleString()} รายการ)`);
      this.lastUploadResult.set({ sent: totalRows, skipped });
      this.uploadCompleted.set(true);
      setTimeout(() => {
        this.uploadProgress.set(0);
        this.uploadStatus.set('');
      }, 2000);
      this.loading.set(false);
    } catch (error: any) {
      console.error('Upload error:', error);
      const errorMsg = error?.message || 'เกิดข้อผิดพลาดในการอัปโหลดข้อมูล';
      this.alert.error(errorMsg);
      this.uploadError.set(errorMsg);
      alert(errorMsg);
      this.loading.set(false);
      this.uploadProgress.set(0);
      this.uploadStatus.set('');
    }
  }

  /** เริ่มอ่านไฟล์ที่เลือกเป็นชุดข้อมูลใหม่ */
  fileUpload(event: Event): void {
    this.data = [];
    this.lineNo = 0;
    this.uploadCompleted.set(false);
    this.lastUploadResult.set(null);
    this.uploadError.set('');
    this.appendMode = false;
    const input = event.target as HTMLInputElement;
    if (!input.files?.length) return;
    
    if (!this.worker) {
      this.alert.error('Worker ไม่พร้อมใช้งาน กรุณาลองใหม่อีกครั้ง');
      return;
    }
    
    const files = Array.from(input.files);
    this.processFiles(files, false);
    
    // Reset input
    input.value = '';
  }

  /** อ่านไฟล์ที่เลือกเพิ่มเติมจากข้อมูลเดิม */
  fileUploadAppend(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.files?.length) return;
    
    if (!this.worker) {
      this.alert.error('Worker ไม่พร้อมใช้งาน กรุณาลองใหม่อีกครั้ง');
      return;
    }
    
    const files = Array.from(input.files);
    this.processFiles(files, true);
    
    // Reset input
    input.value = '';
  }

  /** เปิดตัวเลือกไฟล์สำหรับเพิ่มข้อมูล */
  triggerAppendUpload(): void {
    const inputElement = this.fileUploadInput()?.nativeElement as HTMLInputElement;
    if (inputElement) {
      inputElement.click();
    }
  }

  /** เตรียมข้อมูลสะสมตามโหมดที่เลือกและส่งแต่ละไฟล์ให้ worker */
  private processFiles(files: File[], append: boolean): void {
    this.loading.set(true);
    
    // Initialize accumulators
    if (append) {
      this.accumulatedDataList = [...this.dataList];
      this.accumulatedSumMonthly = [...this.sumMonthly()];
      this.uploadStatus.set(`กำลังอ่านไฟล์เพิ่ม ${files.length} ไฟล์...`);
    } else {
      this.accumulatedDataList = [];
      this.accumulatedSumMonthly = [];
      this.uploadStatus.set(`กำลังอ่าน ${files.length} ไฟล์...`);
    }
    
    this.processingFiles = 0;
    this.totalFilesToProcess = files.length;
    
    // Send each file to worker
    for (const file of files) {
      this.worker!.postMessage({ type: 'parse', file });
    }
  }

  /** ล้างข้อมูล สถิติ กราฟ และสถานะข้อมูลซ้ำเมื่อไม่มีงานกำลังดำเนินการ */
  clearData(): void {
    if (this.loading()) return;
    
    this.dataList = [];
    this.sumMonthly.set([]);
    this.data = [];
    this.lineNo = 0;
    this.uploadCompleted.set(false);
    this.lastUploadResult.set(null);
    this.uploadError.set('');
    this.uploadStatus.set('');
    this.stats.set({
      totalCases: 0,
      casesWithAdjrw0: 0,
      totalAdjrw: 0,
      cmi: 0,
      totalAmount: 0,
      totalPerCase: 0,
      totalPerAdjrw: 0,
      totalPerActlos: 0,
      sumLosMinusLeaveday: 0,
      avgActlosPerCase: 0,
      activeBed: 0,
      totalDays: 0,
      percentExceedWtlos: 0,
      percentExceedOT: 0,
      totalDeath: 0,
      totalDeathRate: 0,
      strokeRefer: 0,
      strokeNoRefer: 0,
      strokeTotal: 0,
      strokeRtpaWithin3h: 0,
      strokeRtpaWithin4h: 0,
      strokeRtpaWithin6h: 0,
      strokeRtpaWithin12h: 0,
      strokeRtpaWithin24h: 0,
      strokeRtpaOver24h: 0,
      strokeTotalAmount: 0,
      strokeTotalAdjrw: 0,
      strokeAvgLos: 0,
      strokeAvgAmount: 0,
      strokeAmountPerAdjrw: 0,
      strokeDeath: 0,
      strokeDeathRate: 0,
      strokeCmi: 0,
      appendicitisTotal: 0,
      appendicitisWithin24h: 0,
      appendicitis24to48h: 0,
      appendicitisOver48h: 0,
      appendicitisTotalAmount: 0,
      appendicitisTotalAdjrw: 0,
      appendicitisAvgLos: 0,
      appendicitisAvgAmount: 0,
      appendicitisAmountPerAdjrw: 0,
      appendicitisDeath: 0,
      appendicitisDeathRate: 0,
      appendicitisCmi: 0,
      deliveryTotal: 0,
      deliveryNormal: 0,
      deliveryCesarean: 0,
      deliveryCesareanEmergency: 0,
      deliveryOther: 0,
      deliveryDeath: 0,
      deliverySingleLive: 0,
      deliverySingleStillbirth: 0,
      deliveryTwinsBothLive: 0,
      deliveryTwinsOneLiveOneStillbirth: 0,
      deliveryTotalAmount: 0,
      deliveryTotalAdjrw: 0,
      deliveryAvgLos: 0,
      deliveryAvgAmount: 0,
      deliveryAmountPerAdjrw: 0,
      deliveryDeathRate: 0,
      deliveryCmi: 0,
      maternalDeath: 0,
      sepsisTotal: 0,
      sepsisDeath: 0,
      sepsisDeathRate: 0,
      sepsisTotalLos: 0,
      sepsisAvgLos: 0,
      sepsisTotalAmount: 0,
      sepsisAvgAmount: 0,
      sepsisTotalAdjrw: 0,
      sepsisCmi: 0,
      amiTotal: 0,
      amiWithPCI: 0,
      amiWithCABG: 0,
      amiWithPciCabgWithin24h: 0,
      amiDeath: 0,
      amiDeathRate: 0,
      amiAvgLos: 0,
      amiAvgAmount: 0,
      amiCmi: 0,
      hipFxTotal: 0,
      hipFxWithSurgery: 0,
      hipFxSurgeryWithin48h: 0,
      hipFxSurgeryWithin72h: 0,
      hipFxSurgeryAfter72h: 0,
      hipFxDeath: 0,
      hipFxDeathRate: 0,
      hipFxAvgLos: 0,
      hipFxAvgAmount: 0,
      hipFxCmi: 0,
    });
    this.chartData.set(null);
    this.referInChartData.set(null);
    this.activeTab.set('upload');
    this.duplicateANs.set([]);
    this.seenANs.clear();
    this.duplicateMap.clear();
    this.modalDuplicateAN.set(false);
    this.cdr.markForCheck();
  }

  /** รวมจำนวนรายการ AN ซ้ำที่ถูกข้ามทั้งหมด */
  get duplicateANsTotal(): number {
    return this.duplicateANs().reduce((sum, d) => sum + d.skippedCount, 0);
  }

  /** เปิดหน้าต่างแสดงรายละเอียด AN ซ้ำ */
  showDuplicateModal(): void {
    this.modalDuplicateAN.set(true);
  }

  /** คำนวณสถิติภาพรวมและสถิติรายกลุ่มโรคจากข้อมูลที่นำเข้า */
  calculateStats(): void {
    const totalCases = this.dataList.length;
    const totalAdjrw = this.dataList.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);
    const casesWithAdjrw = this.dataList.filter(row => +row.ADJRW > 0).length;
    const casesWithAdjrw0 = this.dataList.filter(row => +row.ADJRW === 0).length;
    const totalAmount = this.dataList.reduce((sum, row) => sum + (+row.TOTAL || 0), 0);
    const totalAmountWithAdjrw = this.dataList
      .filter(row => +row.ADJRW > 0)
      .reduce((sum, row) => sum + (+row.TOTAL || 0), 0);

    // Calculate total death (DISCHT = 8 or 9)
    const totalDeath = this.dataList.filter(row => {
      const discht = String(row.DISCHT || '').trim();
      return discht === '8' || discht === '9';
    }).length;
    const totalDeathRate = totalCases > 0 ? (totalDeath / totalCases) * 100 : 0;

    // Calculate LOS statistics (ACTLOS = LOS - LEAVEDAY)
    const sumLosMinusLeaveday = this.dataList.reduce((sum, row) => {
      return sum + (+row.ACTLOS || 0);
    }, 0);

    const casesExceedWtlos = this.dataList.filter(row => {
      const actlos = +row.ACTLOS || 0;
      const wtlos = Math.ceil(+row.WTLOS || 0);
      return actlos > wtlos;
    }).length;

    const casesExceedOT = this.dataList.filter(row => {
      const actlos = +row.ACTLOS || 0;
      const ot = Math.ceil(+row.OT || 0);
      return actlos > ot;
    }).length;

    // Calculate Active Bed (total ACTLOS / number of days from first to last DATEDSC)
    let totalDays = 0;
    let activeBed = 0;
    if (this.dataList.length > 0) {
      const dates = this.dataList
        .map(row => row.DATEDSC)
        .filter(d => d)
        .sort();
      
      if (dates.length > 0) {
        const minDate = dayjs(dates[0]);
        const maxDate = dayjs(dates[dates.length - 1]);
        totalDays = maxDate.diff(minDate, 'day') + 1; // +1 to include both first and last day
        activeBed = totalDays > 0 ? sumLosMinusLeaveday / totalDays : 0;
      }
    }

    /** ตรวจว่ารหัสวินิจฉัยอยู่ในกลุ่มโรคหลอดเลือดสมอง I60-I64 หรือไม่ */
    const isStroke = (icd: string): boolean => {
      if (!icd) return false;
      const code = icd.trim().toUpperCase();
      return code.startsWith('I60') || code.startsWith('I61') || 
             code.startsWith('I62') || code.startsWith('I63') || code.startsWith('I64');
    };

    const strokeCases = this.dataList.filter(row => {
      if (isStroke(row.PDX)) return true;
      for (let i = 1; i <= 13; i++) {
        if (isStroke(row[`SDX${i}`])) return true;
      }
      return false;
    });

    const strokeRefer = strokeCases.filter(row => row.REFERIN?.length === 5).length;
    const strokeNoRefer = strokeCases.filter(row => !row.REFERIN || row.REFERIN.length !== 5).length;
    const strokeTotal = strokeCases.length;

    /** หาเวลาจากการรับไว้รักษาถึงหัตถการ rtPA รหัส 9910 เป็นชั่วโมง */
    const getRtpaHours = (row: any): number | null => {
      for (let i = 1; i <= 20; i++) {
        if (row[`PROC${i}`] === '9910') {
          const dateIn = row[`DATEIN${i}`];
          const timeIn = row[`TIMEIN${i}`];
          
          if (dateIn && row.DATEADM) {
            const admitDateTime = dayjs(`${row.DATEADM} ${row.TIMEADM || '00:00'}`);
            const procDateTime = dayjs(`${dateIn} ${timeIn || '00:00'}`);
            const hoursDiff = procDateTime.diff(admitDateTime, 'hour', true);
            
            if (hoursDiff >= 0) {
              return hoursDiff;
            }
          }
          break;
        }
      }
      return null;
    };

    const strokeRtpaWithin3h = strokeCases.filter(row => {
      const hours = getRtpaHours(row);
      return hours !== null && hours <= 3;
    }).length;
    const strokeRtpaWithin4h = strokeCases.filter(row => {
      const hours = getRtpaHours(row);
      return hours !== null && hours > 3 && hours <= 4;
    }).length;
    const strokeRtpaWithin6h = strokeCases.filter(row => {
      const hours = getRtpaHours(row);
      return hours !== null && hours > 4 && hours <= 6;
    }).length;
    const strokeRtpaWithin12h = strokeCases.filter(row => {
      const hours = getRtpaHours(row);
      return hours !== null && hours > 6 && hours <= 12;
    }).length;
    const strokeRtpaWithin24h = strokeCases.filter(row => {
      const hours = getRtpaHours(row);
      return hours !== null && hours > 12 && hours <= 24;
    }).length;
    const strokeRtpaOver24h = strokeCases.filter(row => {
      const hours = getRtpaHours(row);
      return hours !== null && hours > 24;
    }).length;

    // Calculate additional Stroke statistics
    const strokeTotalAmount = strokeCases.reduce((sum, row) => sum + (+row.TOTAL || 0), 0);
    const strokeTotalAdjrw = strokeCases.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);
    const strokeTotalLos = strokeCases.reduce((sum, row) => sum + (+row.ACTLOS || 0), 0);
    const strokeAvgLos = strokeTotal > 0 ? strokeTotalLos / strokeTotal : 0;
    const strokeAvgAmount = strokeTotal > 0 ? strokeTotalAmount / strokeTotal : 0;
    const strokeAmountPerAdjrw = strokeTotalAdjrw > 0 ? strokeTotalAmount / strokeTotalAdjrw : 0;
    
    const strokeDeath = strokeCases.filter(row => {
      const discht = String(row.DISCHT || '').trim();
      return discht === '8' || discht === '9';
    }).length;
    const strokeDeathRate = strokeTotal > 0 ? (strokeDeath / strokeTotal) * 100 : 0;
    
    const strokeCasesWithAdjrw = strokeCases.filter(row => +row.ADJRW > 0).length;
    const strokeCmi = strokeCasesWithAdjrw > 0 ? strokeTotalAdjrw / strokeCasesWithAdjrw : 0;

    /** ตรวจว่ารหัสวินิจฉัยอยู่ในกลุ่มไส้ติ่งอักเสบ K35-K37 หรือไม่ */
    const isAppendicitis = (icd: string): boolean => {
      if (!icd) return false;
      const code = icd.trim().toUpperCase();
      return code.startsWith('K35') || code.startsWith('K36') || code.startsWith('K37');
    };

    const appendicitisCases = this.dataList.filter(row => {
      if (isAppendicitis(row.PDX)) return true;
      for (let i = 1; i <= 13; i++) {
        if (isAppendicitis(row[`SDX${i}`])) return true;
      }
      return false;
    });

    /** ตรวจหาการผ่าตัดไส้ติ่งและจัดช่วงเวลาตั้งแต่รับไว้รักษาถึงการผ่าตัด */
    const hasSurgery = (row: any): { hasProc: boolean; timeCategory: string } => {
      let hasProc = false;
      let timeCategory = '';

      for (let i = 1; i <= 20; i++) {
        const proc = row[`PROC${i}`];
        if (proc === '4701' || proc === '4709') {
          hasProc = true;
          
          // Calculate time difference
          const dateIn = row[`DATEIN${i}`];
          const timeIn = row[`TIMEIN${i}`];
          
          if (dateIn && row.DATEADM) {
            const admitDateTime = dayjs(`${row.DATEADM} ${row.TIMEADM || '00:00'}`);
            const procDateTime = dayjs(`${dateIn} ${timeIn || '00:00'}`);
            const hoursDiff = procDateTime.diff(admitDateTime, 'hour', true);
            
            if (hoursDiff >= 0 && hoursDiff <= 24) {
              timeCategory = 'within24h';
              break;
            } else if (hoursDiff > 24 && hoursDiff <= 48) {
              timeCategory = '24to48h';
              break;
            } else if (hoursDiff > 48) {
              timeCategory = 'over48h';
              break;
            }
          }
        }
      }
      
      return { hasProc, timeCategory };
    };

    const appendicitisTotal = appendicitisCases.length;
    const appendicitisWithin24h = appendicitisCases.filter(row => {
      const { timeCategory } = hasSurgery(row);
      return timeCategory === 'within24h';
    }).length;
    const appendicitis24to48h = appendicitisCases.filter(row => {
      const { timeCategory } = hasSurgery(row);
      return timeCategory === '24to48h';
    }).length;
    const appendicitisOver48h = appendicitisCases.filter(row => {
      const { timeCategory } = hasSurgery(row);
      return timeCategory === 'over48h';
    }).length;

    // Calculate additional Appendicitis statistics
    const appendicitisTotalAmount = appendicitisCases.reduce((sum, row) => sum + (+row.TOTAL || 0), 0);
    const appendicitisTotalAdjrw = appendicitisCases.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);
    const appendicitisTotalLos = appendicitisCases.reduce((sum, row) => sum + (+row.ACTLOS || 0), 0);
    const appendicitisAvgLos = appendicitisTotal > 0 ? appendicitisTotalLos / appendicitisTotal : 0;
    const appendicitisAvgAmount = appendicitisTotal > 0 ? appendicitisTotalAmount / appendicitisTotal : 0;
    const appendicitisAmountPerAdjrw = appendicitisTotalAdjrw > 0 ? appendicitisTotalAmount / appendicitisTotalAdjrw : 0;
    
    const appendicitisDeath = appendicitisCases.filter(row => {
      const discht = String(row.DISCHT || '').trim();
      return discht === '8' || discht === '9';
    }).length;
    const appendicitisDeathRate = appendicitisTotal > 0 ? (appendicitisDeath / appendicitisTotal) * 100 : 0;
    
    const appendicitisCasesWithAdjrw = appendicitisCases.filter(row => +row.ADJRW > 0).length;
    const appendicitisCmi = appendicitisCasesWithAdjrw > 0 ? appendicitisTotalAdjrw / appendicitisCasesWithAdjrw : 0;

    /** ตรวจรหัสวินิจฉัยหลักและรองว่าอยู่ในกลุ่มการคลอดหรือไม่ */
    const isDelivery = (row: any): boolean => {
      // Check PDX
      if (row.PDX) {
        const pdx = row.PDX.trim().toUpperCase();
        if (pdx.startsWith('O80') || pdx.startsWith('O82') || 
            (pdx.startsWith('O') && pdx >= 'O60' && pdx <= 'O84')) {
          return true;
        }
      }
      // Check SDX
      for (let i = 1; i <= 13; i++) {
        const sdx = row[`SDX${i}`];
        if (sdx) {
          const code = sdx.trim().toUpperCase();
          if (code.startsWith('O80') || code.startsWith('O82') || 
              (code.startsWith('O') && code >= 'O60' && code <= 'O84')) {
            return true;
          }
        }
      }
      return false;
    };

    const deliveryCases = this.dataList.filter(row => isDelivery(row));
    const deliveryTotal = deliveryCases.length;
    
    const deliveryNormal = deliveryCases.filter(row => {
      if (row.PDX?.startsWith('O80')) return true;
      for (let i = 1; i <= 13; i++) {
        if (row[`SDX${i}`]?.startsWith('O80')) return true;
      }
      return false;
    }).length;

    const deliveryCesarean = deliveryCases.filter(row => {
      if (row.PDX?.startsWith('O82')) return true;
      for (let i = 1; i <= 13; i++) {
        if (row[`SDX${i}`]?.startsWith('O82')) return true;
      }
      return false;
    }).length;

    const deliveryCesareanEmergency = deliveryCases.filter(row => {
      /** ตรวจรหัสการผ่าคลอดฉุกเฉิน O82.1 หรือ O821 */
      const checkCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        return c.startsWith('O82.1') || c === 'O821';
      };
      if (checkCode(row.PDX)) return true;
      for (let i = 1; i <= 13; i++) {
        if (checkCode(row[`SDX${i}`])) return true;
      }
      return false;
    }).length;

    const deliveryOther = deliveryTotal - deliveryNormal - deliveryCesarean;

    const deliveryDeath = deliveryCases.filter(row => {
      const discht = String(row.DISCHT || '').trim();
      return discht === '8' || discht === '9';
    }).length;

    // Calculate delivery outcome statistics (Z37.x)
    const deliverySingleLive = deliveryCases.filter(row => {
      /** ตรวจรหัสผลการคลอดทารกเดี่ยวมีชีพ Z37.0 หรือ Z370 */
      const checkCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        return c.startsWith('Z37.0') || c === 'Z370';
      };
      if (checkCode(row.PDX)) return true;
      for (let i = 1; i <= 13; i++) {
        if (checkCode(row[`SDX${i}`])) return true;
      }
      return false;
    }).length;

    const deliverySingleStillbirth = deliveryCases.filter(row => {
      /** ตรวจรหัสผลการคลอดทารกเดี่ยวตายคลอด Z37.1 หรือ Z371 */
      const checkCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        return c.startsWith('Z37.1') || c === 'Z371';
      };
      if (checkCode(row.PDX)) return true;
      for (let i = 1; i <= 13; i++) {
        if (checkCode(row[`SDX${i}`])) return true;
      }
      return false;
    }).length;

    const deliveryTwinsBothLive = deliveryCases.filter(row => {
      /** ตรวจรหัสผลการคลอดแฝดมีชีพทั้งคู่ Z37.2 หรือ Z372 */
      const checkCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        return c.startsWith('Z37.2') || c === 'Z372';
      };
      if (checkCode(row.PDX)) return true;
      for (let i = 1; i <= 13; i++) {
        if (checkCode(row[`SDX${i}`])) return true;
      }
      return false;
    }).length;

    const deliveryTwinsOneLiveOneStillbirth = deliveryCases.filter(row => {
      /** ตรวจรหัสผลการคลอดแฝดมีชีพหนึ่งรายและตายคลอดหนึ่งราย Z37.3 หรือ Z373 */
      const checkCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        return c.startsWith('Z37.3') || c === 'Z373';
      };
      if (checkCode(row.PDX)) return true;
      for (let i = 1; i <= 13; i++) {
        if (checkCode(row[`SDX${i}`])) return true;
      }
      return false;
    }).length;

    // Calculate additional Delivery statistics
    const deliveryTotalAmount = deliveryCases.reduce((sum, row) => sum + (+row.TOTAL || 0), 0);
    const deliveryTotalAdjrw = deliveryCases.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);
    const deliveryTotalLos = deliveryCases.reduce((sum, row) => sum + (+row.ACTLOS || 0), 0);
    const deliveryAvgLos = deliveryTotal > 0 ? deliveryTotalLos / deliveryTotal : 0;
    const deliveryAvgAmount = deliveryTotal > 0 ? deliveryTotalAmount / deliveryTotal : 0;
    const deliveryAmountPerAdjrw = deliveryTotalAdjrw > 0 ? deliveryTotalAmount / deliveryTotalAdjrw : 0;
    const deliveryDeathRate = deliveryTotal > 0 ? (deliveryDeath / deliveryTotal) * 100 : 0;
    
    const deliveryCasesWithAdjrw = deliveryCases.filter(row => +row.ADJRW > 0).length;
    const deliveryCmi = deliveryCasesWithAdjrw > 0 ? deliveryTotalAdjrw / deliveryCasesWithAdjrw : 0;

    // Calculate Maternal Death statistics
    // ICD: O80-O86, O95, O721, O151, O881, O85 AND DISCHT in (8, 9)
    const maternalDeath = this.dataList.filter(row => {
      // Check if DISCHT is 8 or 9
      const discht = String(row.DISCHT || '').trim();
      if (discht !== '8' && discht !== '9') return false;

      /** ตรวจรหัสวินิจฉัยที่ใช้จัดกลุ่มการเสียชีวิตของมารดา */
      const isMaternalDeathCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        // O80-O86
        if (c >= 'O80' && c <= 'O86') return true;
        // O95
        if (c.startsWith('O95')) return true;
        // O72.1, O15.1, O88.1
        if (c.startsWith('O72.1') || c === 'O721') return true;
        if (c.startsWith('O15.1') || c === 'O151') return true;
        if (c.startsWith('O88.1') || c === 'O881') return true;
        // O85
        if (c.startsWith('O85')) return true;
        return false;
      };

      // Check PDX
      if (isMaternalDeathCode(row.PDX)) return true;
      // Check SDX
      for (let i = 1; i <= 13; i++) {
        if (isMaternalDeathCode(row[`SDX${i}`])) return true;
      }
      return false;
    }).length;

    /** ตรวจรหัสวินิจฉัยหลักและรองว่าอยู่ในกลุ่มภาวะติดเชื้อในกระแสเลือดหรือไม่ */
    const isSepsis = (row: any): boolean => {
      /** ตรวจรหัส A40 หรือ A41 */
      const checkCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        return c.startsWith('A40') || c.startsWith('A41');
      };
      // Check PDX
      if (checkCode(row.PDX)) return true;
      // Check SDX
      for (let i = 1; i <= 13; i++) {
        if (checkCode(row[`SDX${i}`])) return true;
      }
      return false;
    };

    const sepsisCases = this.dataList.filter(row => isSepsis(row));
    const sepsisTotal = sepsisCases.length;

    const sepsisDeath = sepsisCases.filter(row => {
      const discht = String(row.DISCHT || '').trim();
      return discht === '8' || discht === '9';
    }).length;

    const sepsisDeathRate = sepsisTotal > 0 ? (sepsisDeath / sepsisTotal) * 100 : 0;

    const sepsisTotalLos = sepsisCases.reduce((sum, row) => sum + (+row.ACTLOS || 0), 0);
    const sepsisAvgLos = sepsisTotal > 0 ? sepsisTotalLos / sepsisTotal : 0;

    const sepsisTotalAmount = sepsisCases.reduce((sum, row) => sum + (+row.TOTAL || 0), 0);
    const sepsisAvgAmount = sepsisTotal > 0 ? sepsisTotalAmount / sepsisTotal : 0;

    const sepsisTotalAdjrw = sepsisCases.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);
    const sepsisCasesWithAdjrw = sepsisCases.filter(row => +row.ADJRW > 0).length;
    const sepsisCmi = sepsisCasesWithAdjrw > 0 ? sepsisTotalAdjrw / sepsisCasesWithAdjrw : 0;

    /** ตรวจรหัสวินิจฉัยหลักและรองว่าอยู่ในกลุ่มกล้ามเนื้อหัวใจตายเฉียบพลันหรือไม่ */
    const isAMI = (row: any): boolean => {
      /** ตรวจรหัส I21 หรือ I22 */
      const checkCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        return c.startsWith('I21') || c.startsWith('I22');
      };
      // Check PDX
      if (checkCode(row.PDX)) return true;
      // Check SDX
      for (let i = 1; i <= 13; i++) {
        if (checkCode(row[`SDX${i}`])) return true;
      }
      return false;
    };

    /** ตรวจว่ามีรหัสหัตถการขยายหลอดเลือดหัวใจ PCI หรือไม่ */
    const hasPCI = (row: any): boolean => {
      const pciCodes = ['3601', '3602', '3605', '3606', '3607', '3609'];
      for (let i = 1; i <= 20; i++) {
        const proc = row[`PROC${i}`];
        if (proc && pciCodes.includes(proc.trim())) return true;
      }
      return false;
    };

    /** ตรวจว่ามีรหัสหัตถการผ่าตัดทำทางเบี่ยงหลอดเลือดหัวใจ CABG หรือไม่ */
    const hasCABG = (row: any): boolean => {
      for (let i = 1; i <= 20; i++) {
        const proc = row[`PROC${i}`];
        if (proc) {
          const p = proc.trim();
          // CABG 3610-3619
          if (p >= '3610' && p <= '3619') return true;
        }
      }
      return false;
    };

    const amiCases = this.dataList.filter(row => isAMI(row));
    const amiTotal = amiCases.length;

    const amiWithPCI = amiCases.filter(row => hasPCI(row)).length;
    const amiWithCABG = amiCases.filter(row => hasCABG(row)).length;

    // Check PCI/CABG within 24h (assume if they have the procedure, it's within admission period)
    // For better accuracy, would need DATEADM, TIMEADM vs procedure date/time
    const amiWithPciCabgWithin24h = amiCases.filter(row => {
      // Simple proxy: if LOS >= 1 and has PCI or CABG, assume within 24h
      // Real implementation would compare DATEADM+TIMEADM with procedure datetime
      const los = +row.LOS || 0;
      return (hasPCI(row) || hasCABG(row));
    }).length;

    const amiDeath = amiCases.filter(row => {
      const discht = String(row.DISCHT || '').trim();
      return discht === '8' || discht === '9';
    }).length;

    const amiDeathRate = amiTotal > 0 ? (amiDeath / amiTotal) * 100 : 0;

    const amiTotalLos = amiCases.reduce((sum, row) => sum + (+row.ACTLOS || 0), 0);
    const amiAvgLos = amiTotal > 0 ? amiTotalLos / amiTotal : 0;

    const amiTotalAmount = amiCases.reduce((sum, row) => sum + (+row.TOTAL || 0), 0);
    const amiAvgAmount = amiTotal > 0 ? amiTotalAmount / amiTotal : 0;

    const amiTotalAdjrw = amiCases.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);
    const amiCasesWithAdjrw = amiCases.filter(row => +row.ADJRW > 0).length;
    const amiCmi = amiCasesWithAdjrw > 0 ? amiTotalAdjrw / amiCasesWithAdjrw : 0;

    /** ตรวจรหัสวินิจฉัยหลักและรองว่าอยู่ในกลุ่มกระดูกสะโพกหักหรือไม่ */
    const isHipFracture = (row: any): boolean => {
      /** ตรวจรหัส S720-S722 */
      const checkCode = (code: string): boolean => {
        if (!code) return false;
        const c = code.trim().toUpperCase();
        return c.startsWith('S720') || c.startsWith('S721') || c.startsWith('S722');
      };
      // Check PDX
      if (checkCode(row.PDX)) return true;
      // Check SDX
      for (let i = 1; i <= 13; i++) {
        if (checkCode(row[`SDX${i}`])) return true;
      }
      return false;
    };

    /** ตรวจหาการผ่าตัดสะโพกและเวลาตั้งแต่รับไว้รักษาถึงการผ่าตัด */
    const hasHipSurgery = (row: any): { hasProc: boolean; hoursToSurgery: number | null } => {
      const surgeryProcs = ['8151', '8152', '7935', '7805'];
      
      for (let i = 1; i <= 20; i++) {
        const proc = row[`PROC${i}`];
        if (proc && surgeryProcs.includes(proc.trim())) {
          const dateIn = row[`DATEIN${i}`];
          const timeIn = row[`TIMEIN${i}`];
          
          if (dateIn && row.DATEADM) {
            const admitDateTime = dayjs(`${row.DATEADM} ${row.TIMEADM || '00:00'}`);
            const procDateTime = dayjs(`${dateIn} ${timeIn || '00:00'}`);
            const hoursDiff = procDateTime.diff(admitDateTime, 'hour', true);
            
            if (hoursDiff >= 0) {
              return { hasProc: true, hoursToSurgery: hoursDiff };
            }
          }
          // If no valid date, still count as having procedure
          return { hasProc: true, hoursToSurgery: null };
        }
      }
      return { hasProc: false, hoursToSurgery: null };
    };

    const hipFxCases = this.dataList.filter(row => {
      // Check if hip fracture
      if (!isHipFracture(row)) return false;
      // Check if age 60+
      const age = +row.AGE_Y || 0;
      return age >= 60;
    });

    const hipFxTotal = hipFxCases.length;

    const hipFxWithSurgery = hipFxCases.filter(row => hasHipSurgery(row).hasProc).length;

    const hipFxSurgeryWithin48h = hipFxCases.filter(row => {
      const { hasProc, hoursToSurgery } = hasHipSurgery(row);
      return hasProc && hoursToSurgery !== null && hoursToSurgery <= 48;
    }).length;

    const hipFxSurgeryWithin72h = hipFxCases.filter(row => {
      const { hasProc, hoursToSurgery } = hasHipSurgery(row);
      return hasProc && hoursToSurgery !== null && hoursToSurgery > 48 && hoursToSurgery <= 72;
    }).length;

    const hipFxSurgeryAfter72h = hipFxCases.filter(row => {
      const { hasProc, hoursToSurgery } = hasHipSurgery(row);
      return hasProc && hoursToSurgery !== null && hoursToSurgery > 72;
    }).length;

    const hipFxDeath = hipFxCases.filter(row => {
      const discht = String(row.DISCHT || '').trim();
      return discht === '8' || discht === '9';
    }).length;

    const hipFxDeathRate = hipFxTotal > 0 ? (hipFxDeath / hipFxTotal) * 100 : 0;

    const hipFxTotalLos = hipFxCases.reduce((sum, row) => sum + (+row.ACTLOS || 0), 0);
    const hipFxAvgLos = hipFxTotal > 0 ? hipFxTotalLos / hipFxTotal : 0;

    const hipFxTotalAmount = hipFxCases.reduce((sum, row) => sum + (+row.TOTAL || 0), 0);
    const hipFxAvgAmount = hipFxTotal > 0 ? hipFxTotalAmount / hipFxTotal : 0;

    const hipFxTotalAdjrw = hipFxCases.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);
    const hipFxCasesWithAdjrw = hipFxCases.filter(row => +row.ADJRW > 0).length;
    const hipFxCmi = hipFxCasesWithAdjrw > 0 ? hipFxTotalAdjrw / hipFxCasesWithAdjrw : 0;

    this.stats.set({
      totalCases,
      casesWithAdjrw0,
      totalAdjrw,
      cmi: casesWithAdjrw > 0 ? totalAdjrw / casesWithAdjrw : 0,
      totalAmount,
      totalPerCase: totalCases > 0 ? totalAmount / totalCases : 0,
      totalPerAdjrw: totalAdjrw > 0 ? totalAmountWithAdjrw / totalAdjrw : 0,
      totalPerActlos: sumLosMinusLeaveday > 0 ? totalAmount / sumLosMinusLeaveday : 0,
      sumLosMinusLeaveday,
      avgActlosPerCase: totalCases > 0 ? sumLosMinusLeaveday / totalCases : 0,
      activeBed,
      totalDays,
      percentExceedWtlos: totalCases > 0 ? (casesExceedWtlos / totalCases) * 100 : 0,
      percentExceedOT: totalCases > 0 ? (casesExceedOT / totalCases) * 100 : 0,
      totalDeath,
      totalDeathRate,
      strokeRefer,
      strokeNoRefer,
      strokeTotal,
      strokeRtpaWithin3h,
      strokeRtpaWithin4h,
      strokeRtpaWithin6h,
      strokeRtpaWithin12h,
      strokeRtpaWithin24h,
      strokeRtpaOver24h,
      strokeTotalAmount,
      strokeTotalAdjrw,
      strokeAvgLos,
      strokeAvgAmount,
      strokeAmountPerAdjrw,
      strokeDeath,
      strokeDeathRate,
      strokeCmi,
      appendicitisTotal,
      appendicitisWithin24h,
      appendicitis24to48h,
      appendicitisOver48h,
      appendicitisTotalAmount,
      appendicitisTotalAdjrw,
      appendicitisAvgLos,
      appendicitisAvgAmount,
      appendicitisAmountPerAdjrw,
      appendicitisDeath,
      appendicitisDeathRate,
      appendicitisCmi,
      deliveryTotal,
      deliveryNormal,
      deliveryCesarean,
      deliveryCesareanEmergency,
      deliveryOther,
      deliveryDeath,
      deliverySingleLive,
      deliverySingleStillbirth,
      deliveryTwinsBothLive,
      deliveryTwinsOneLiveOneStillbirth,
      deliveryTotalAmount,
      deliveryTotalAdjrw,
      deliveryAvgLos,
      deliveryAvgAmount,
      deliveryAmountPerAdjrw,
      deliveryDeathRate,
      deliveryCmi,
      maternalDeath,
      sepsisTotal,
      sepsisDeath,
      sepsisDeathRate,
      sepsisTotalLos,
      sepsisAvgLos,
      sepsisTotalAmount,
      sepsisAvgAmount,
      sepsisTotalAdjrw,
      sepsisCmi,
      amiTotal,
      amiWithPCI,
      amiWithCABG,
      amiWithPciCabgWithin24h,
      amiDeath,
      amiDeathRate,
      amiAvgLos,
      amiAvgAmount,
      amiCmi,
      hipFxTotal,
      hipFxWithSurgery,
      hipFxSurgeryWithin48h,
      hipFxSurgeryWithin72h,
      hipFxSurgeryAfter72h,
      hipFxDeath,
      hipFxDeathRate,
      hipFxAvgLos,
      hipFxAvgAmount,
      hipFxCmi,
    });
  }

  /** เตรียมจำนวนราย ผลรวม AdjRW, CMI และค่ารักษา แยกตามสถานะการส่งต่อ */
  prepareChartData(): void {
    // Group by REFERIN
    const groups: { [key: string]: any[] } = {
      'ไม่มี Refer': [],
      'มี Refer': [],
    };

    this.dataList.forEach(row => {
      const hasRefer = row.REFERIN && row.REFERIN.length === 5;
      const key = hasRefer ? 'มี Refer' : 'ไม่มี Refer';
      groups[key].push(row);
    });

    const chartData = Object.keys(groups).map(key => {
      const items = groups[key];
      const count = items.length;
      const sumAdjrw = items.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);
      const casesWithAdjrw = items.filter(row => +row.ADJRW > 0).length;
      const cmi = casesWithAdjrw > 0 ? sumAdjrw / casesWithAdjrw : 0;
      const sumTotal = items.reduce((sum, row) => sum + (+row.TOTAL || 0), 0);

      return {
        name: key,
        count,
        sumAdjrw,
        cmi,
        sumTotal,
      };
    });

    this.chartData.set(chartData);
    // Chart will be initialized by effect
  }

  /** สร้างกราฟสรุปข้อมูลแยกตามสถานะการส่งต่อจากข้อมูลที่เตรียมไว้ */
  initChart(): void {
    const container = this.chartContainer()?.nativeElement;
    if (!container || !this.chartData()) return;

    if (this.chartInstance) {
      this.chartInstance.dispose();
    }

    this.chartInstance = echarts.init(container);
    const data = this.chartData();

    const option: EChartsOption = {
      title: {
        text: 'สรุปข้อมูลแยกตาม Refer In',
        left: 'center',
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
      },
      legend: {
        data: ['จำนวนราย', 'Sum AdjRW', 'CMI', 'Sum Total (บาท)'],
        top: '10%',
      },
      grid: {
        left: '3%',
        right: '4%',
        bottom: '3%',
        containLabel: true,
      },
      xAxis: {
        type: 'category',
        data: data.map((d: any) => d.name),
      },
      yAxis: [
        {
          type: 'value',
          name: 'จำนวน',
          position: 'left',
        },
        {
          type: 'value',
          name: 'CMI',
          position: 'right',
        },
      ],
      series: [
        {
          name: 'จำนวนราย',
          type: 'bar',
          data: data.map((d: any) => d.count),
          itemStyle: { color: '#5470c6' },
        },
        {
          name: 'Sum AdjRW',
          type: 'bar',
          data: data.map((d: any) => parseFloat(d.sumAdjrw.toFixed(2))),
          itemStyle: { color: '#91cc75' },
        },
        {
          name: 'CMI',
          type: 'line',
          yAxisIndex: 1,
          data: data.map((d: any) => parseFloat(d.cmi.toFixed(4))),
          itemStyle: { color: '#fac858' },
        },
        {
          name: 'Sum Total (บาท)',
          type: 'bar',
          data: data.map((d: any) => Math.round(d.sumTotal / 1000)),
          itemStyle: { color: '#ee6666' },
        },
      ],
    };

    this.chartInstance.setOption(option);
  }

  /** เตรียมข้อมูล 20 หน่วยบริการที่ส่งต่อผู้ป่วยมามากที่สุด */
  prepareReferInChartData(): void {
    // Group by REFERIN (hospital code)
    const referInMap: { [key: string]: any[] } = {};

    this.dataList.forEach(row => {
      const referin = row.REFERIN;
      if (referin && referin.length === 5) {
        if (!referInMap[referin]) {
          referInMap[referin] = [];
        }
        referInMap[referin].push(row);
      }
    });

    const chartData = Object.keys(referInMap)
      .map(hcode => {
        const items = referInMap[hcode];
        const count = items.length;
        const sumAdjrw = items.reduce((sum, row) => sum + (+row.ADJRW || 0), 0);

        return {
          hcode,
          count,
          sumAdjrw,
        };
      })
      .sort((a, b) => b.count - a.count) // Sort by count descending
      .slice(0, 20); // Top 20 hospitals

    this.referInChartData.set(chartData);
  }

  /** สร้างกราฟแสดงจำนวนรายและผลรวม AdjRW แยกตามหน่วยบริการที่ส่งต่อ */
  initReferInChart(): void {
    const container = this.chartContainer2()?.nativeElement;
    if (!container || !this.referInChartData()) return;

    if (this.chartInstance2) {
      this.chartInstance2.dispose();
    }

    this.chartInstance2 = echarts.init(container);
    const data = this.referInChartData();

    const option: EChartsOption = {
      title: {
        text: 'Top 20 สถานพยาบาลที่ส่งต่อมา (Refer In)',
        left: 'center',
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        /** จัดรูปแบบรายละเอียดจำนวนรายและ AdjRW ในคำอธิบายกราฟ */
        formatter: (params: any) => {
          const data = params[0];
          return `<strong>${data.name}</strong><br/>
                  จำนวนราย: ${data.value.toLocaleString()}<br/>
                  Sum AdjRW: ${params[1].value.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        },
      },
      legend: {
        data: ['จำนวนราย', 'Sum AdjRW'],
        top: '10%',
      },
      grid: {
        left: '3%',
        right: '4%',
        bottom: '15%',
        containLabel: true,
      },
      xAxis: {
        type: 'category',
        data: data.map((d: any) => d.hcode),
        axisLabel: {
          rotate: 45,
          interval: 0,
        },
      },
      yAxis: [
        {
          type: 'value',
          name: 'จำนวนราย',
          position: 'left',
        },
        {
          type: 'value',
          name: 'Sum AdjRW',
          position: 'right',
        },
      ],
      series: [
        {
          name: 'จำนวนราย',
          type: 'bar',
          data: data.map((d: any) => d.count),
          itemStyle: { color: '#5470c6' },
        },
        {
          name: 'Sum AdjRW',
          type: 'line',
          yAxisIndex: 1,
          data: data.map((d: any) => parseFloat(d.sumAdjrw.toFixed(2))),
          itemStyle: { color: '#ee6666' },
          lineStyle: { width: 3 },
        },
      ],
    };

    this.chartInstance2.setOption(option);
  }

  /** เปิดหน้าต่างแสดงข้อมูลทั้งหมดของรายการที่เลือก */
  showDetail(row: any): void {
    this.currentRow = row;
    this.structure = Object.keys(row);
    this.modalDetail.set(true);
    this.cdr.markForCheck();
  }

  /** กรองและเปิดรายการ AdjRW เป็นศูนย์ รับส่งต่อ หรือเสียชีวิตตามเดือนที่เลือก */
  showList(type: string, monthly: string): void {
    this.currentShow = type;
    this.dataShow = [];
    if (type === 'rw0') this.showTitle = 'ทะเบียนผู้ป่วยใน ที่มีค่า RW=0';
    else if (type === 'refer') this.showTitle = 'ทะเบียนผู้ป่วยใน ที่รับรักษาจากการส่งต่อ (Refer In)';
    else if (type === 'dead') this.showTitle = 'ทะเบียนผู้ป่วยใน ที่เสียชีวิต';
    else this.showTitle = '';

    this.dataShow = this.dataList.filter((row) =>
      monthly === dayjs(row.DATEDSC).format('YYYY-MM') && (
        (type === 'rw0' && +row.ADJRW === 0) ||
        (type === 'refer' && row.REFERIN?.length === 5) ||
        (type === 'dead' && (row.DISCHS === 8 || row.DISCHS === 9))
      )
    );
    this.modalList.set(true);
    this.cdr.markForCheck();
  }

  /** ส่งออกข้อมูลตามเดือนหรือรายการที่เปิดอยู่ พร้อมต่อท้ายชื่อไฟล์ด้วยวันเวลา */
  async onExport(type: string, monthly: string): Promise<void> {
    this.loading.set(true);
    const data =
      type === monthly
        ? this.dataList.filter((row) => monthly === dayjs(row.DATEDSC).format('YYYY-MM'))
        : this.dataShow;
    await this.excel.exportAsExcelFile(data, type, '_' + dayjs().format('YYYYMMDD_HHmmss'));
    this.loading.set(false);
    this.cdr.markForCheck();
  }

  /** ส่งออกข้อมูลผู้ป่วยทั้งหมดพร้อมต่อท้ายชื่อไฟล์ด้วยวันเวลา */
  async onExportAll(): Promise<void> {
    this.loading.set(true);
    await this.excel.exportAsExcelFile(this.dataList, 'cmi', '_' + dayjs().format('YYYYMMDD_HHmmss'));
    this.loading.set(false);
    this.cdr.markForCheck();
  }

  /** ส่งออกข้อมูลสรุปรายเดือนพร้อมต่อท้ายชื่อไฟล์ด้วยวันเวลา */
  async onExportSummary(): Promise<void> {
    this.loading.set(true);
    await this.excel.exportAsExcelFile(this.sumMonthly(), 'cmi_monthly', '_' + dayjs().format('YYYYMMDD_HHmmss'));
    this.loading.set(false);
    this.cdr.markForCheck();
  }
}
