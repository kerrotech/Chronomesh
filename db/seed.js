const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, 'chronomesh.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

// ── Name pools ──
const FIRST_NAMES = [
  'James','Mary','Robert','Patricia','John','Jennifer','Michael','Linda','David','Elizabeth',
  'William','Barbara','Richard','Susan','Joseph','Jessica','Thomas','Sarah','Christopher','Karen',
  'Charles','Lisa','Daniel','Nancy','Matthew','Betty','Anthony','Margaret','Mark','Sandra',
  'Donald','Ashley','Steven','Kimberly','Paul','Emily','Andrew','Donna','Joshua','Michelle',
  'Kenneth','Carol','Kevin','Amanda','Brian','Dorothy','George','Melissa','Timothy','Deborah',
  'Aiden','Olivia','Liam','Emma','Noah','Ava','Ethan','Sophia','Mason','Isabella',
  'Lucas','Mia','Logan','Charlotte','Alexander','Amelia','Jacob','Harper','Jackson','Evelyn',
  'Sebastian','Abigail','Mateo','Ella','Jack','Avery','Owen','Scarlett','Theodore','Grace',
  'Amir','Chloe','Santiago','Victoria','Ezra','Riley','Kai','Aria','Caleb','Lily',
  'Jayden','Zoey','Diego','Penelope','Elijah','Layla','Adrian','Nora','Gabriel','Camila',
];

const LAST_NAMES = [
  'Smith','Johnson','Williams','Brown','Jones','Garcia','Miller','Davis','Rodriguez','Martinez',
  'Hernandez','Lopez','Gonzalez','Wilson','Anderson','Thomas','Taylor','Moore','Jackson','Martin',
  'Lee','Perez','Thompson','White','Harris','Sanchez','Clark','Ramirez','Lewis','Robinson',
  'Walker','Young','Allen','King','Wright','Scott','Torres','Nguyen','Hill','Flores',
  'Green','Adams','Nelson','Baker','Hall','Rivera','Campbell','Mitchell','Carter','Roberts',
  'Gomez','Phillips','Evans','Turner','Diaz','Parker','Cruz','Edwards','Collins','Reyes',
  'Stewart','Morris','Morales','Murphy','Cook','Rogers','Gutierrez','Ortiz','Morgan','Cooper',
  'Peterson','Bailey','Reed','Kelly','Howard','Ramos','Kim','Cox','Ward','Richardson',
  'Watson','Brooks','Chavez','Wood','James','Bennett','Gray','Mendoza','Ruiz','Hughes',
  'Price','Alvarez','Castillo','Sanders','Patel','Myers','Long','Ross','Foster','Jimenez',
];

// Grade → model mapping
const GRADE_MODELS = {
  '12': 'Lenovo 500e',
  '11': 'Lenovo 300e Gen 2',
  '10': 'Lenovo 300e Gen 4.2',
  '9':  'Lenovo 300e Gen 4.3',
};

const GRADES = ['9','10','11','12'];

const DEVICE_STATUSES = ['Active','Lost'];
const DEVICE_STATUS_WEIGHTS = [0.95, 0.05];

const STUDENT_STATUSES = ['Active','Graduated','Transferred','Withdrawn'];
const STUDENT_STATUS_WEIGHTS = [0.90, 0.04, 0.03, 0.03];


const ASSIGNED_BY = ['Admin', 'J. Smith', 'M. Garcia', 'T. Johnson', 'K. Williams'];

// ── Helpers ──
function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function weightedPick(items, weights) {
  const r = Math.random();
  let cum = 0;
  for (let i = 0; i < items.length; i++) {
    cum += weights[i];
    if (r < cum) return items[i];
  }
  return items[items.length - 1];
}

function pad(n, len) {
  return String(n).padStart(len, '0');
}

function randomDate(startYear, endYear) {
  const start = new Date(startYear, 0, 1);
  const end = new Date(endYear, 11, 31);
  const d = new Date(start.getTime() + Math.random() * (end.getTime() - start.getTime()));
  return d.toISOString().split('T')[0];
}

function addDays(dateStr, days) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
}

// ── Main seed ──
function seed() {
  // Remove existing DB with retry logic
  if (fs.existsSync(DB_PATH)) {
    try {
      fs.unlinkSync(DB_PATH);
    } catch (err) {
      if (err.code === 'EBUSY') {
        console.log('Database file locked, attempting to move it instead...');
        try {
          fs.renameSync(DB_PATH, DB_PATH + '.backup');
          fs.existsSync(DB_PATH + '-shm') && fs.unlinkSync(DB_PATH + '-shm');
          fs.existsSync(DB_PATH + '-wal') && fs.unlinkSync(DB_PATH + '-wal');
        } catch (e) {
          console.warn('Could not remove old database, this may cause issues:', e.message);
        }
      } else {
        throw err;
      }
    }
  }

  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // Drop existing tables if they exist
  try {
    db.exec(`
      DROP TABLE IF EXISTS device_assignments;
      DROP TABLE IF EXISTS service_history;
      DROP TABLE IF EXISTS damage_history;
      DROP TABLE IF EXISTS devices;
      DROP TABLE IF EXISTS students;
      DROP TABLE IF EXISTS settings;
    `);
  } catch (e) {
    console.log('Note: Some tables may not have existed, continuing...');
  }

  // Run schema
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schema);

  // ── Generate Students ──
  // IDs from 18880 to 21482, skip some to total 1908
  const idStart = 18880;
  const idEnd = 21482;
  const idRange = idEnd - idStart + 1; // 2603 possible IDs
  const targetCount = 1908;
  const skipCount = idRange - targetCount; // 695 IDs to skip

  // Build a set of IDs to skip
  const skipSet = new Set();
  const allIds = [];
  for (let id = idStart; id <= idEnd; id++) allIds.push(id);
  // Randomly select IDs to skip
  const shuffledIds = [...allIds];
  for (let i = shuffledIds.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffledIds[i], shuffledIds[j]] = [shuffledIds[j], shuffledIds[i]];
  }
  for (let i = 0; i < skipCount; i++) {
    skipSet.add(shuffledIds[i]);
  }

  // Collect the student IDs in order
  const studentIds = allIds.filter(id => !skipSet.has(id));

  console.log(`Generating ${studentIds.length} students (IDs ${idStart}-${idEnd}, ${skipCount} skipped)...`);
  const insertStudent = db.prepare(
    `INSERT INTO students (student_id, first_name, last_name, grade, email, status) VALUES (?, ?, ?, ?, ?, ?)`
  );

  const emailSet = new Set();
  const students = [];

  const insertStudents = db.transaction(() => {
    for (let i = 0; i < studentIds.length; i++) {
      const studentId = String(studentIds[i]);
      const firstName = pick(FIRST_NAMES);
      const lastName = pick(LAST_NAMES);
      const grade = pick(GRADES);
      const status = weightedPick(STUDENT_STATUSES, STUDENT_STATUS_WEIGHTS);

      let email = `${firstName.toLowerCase()}.${lastName.toLowerCase()}@district.edu`;
      let emailSuffix = 2;
      while (emailSet.has(email)) {
        email = `${firstName.toLowerCase()}.${lastName.toLowerCase()}${emailSuffix}@district.edu`;
        emailSuffix++;
      }
      emailSet.add(email);

      insertStudent.run(studentId, firstName, lastName, grade, email, status);
      students.push({ id: i + 1, studentId, firstName, lastName, grade, status });
    }
  });
  insertStudents();

  // ── Generate Devices ──
  // Model distribution matches grade distribution from students
  // Count students per grade to determine device model mix
  const gradeCount = { '9': 0, '10': 0, '11': 0, '12': 0 };
  students.forEach(s => gradeCount[s.grade]++);

  console.log('Generating 2300 devices...');
  const insertDevice = db.prepare(
    `INSERT INTO devices (asset_tag, serial_number, status, model) VALUES (?, ?, ?, ?)`
  );

  const devices = [];

  // Build a model list proportional to grade distribution, then fill to 2300
  const modelList = [];
  const totalStudents = students.length;
  for (const grade of GRADES) {
    const proportion = gradeCount[grade] / totalStudents;
    const count = Math.round(proportion * 2300);
    for (let i = 0; i < count; i++) {
      modelList.push(GRADE_MODELS[grade]);
    }
  }
  // Pad or trim to exactly 2300
  while (modelList.length < 2300) modelList.push(pick(Object.values(GRADE_MODELS)));
  while (modelList.length > 2300) modelList.pop();
  // Shuffle so models aren't grouped by order
  for (let i = modelList.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [modelList[i], modelList[j]] = [modelList[j], modelList[i]];
  }

  const insertDevices = db.transaction(() => {
    for (let i = 0; i < 2300; i++) {
      const assetTag = pad(1000 + i, 6);
      const serial = `PF${pad(i, 4)}`;
      const status = weightedPick(DEVICE_STATUSES, DEVICE_STATUS_WEIGHTS);
      const model = modelList[i];

      insertDevice.run(assetTag, serial, status, model);
      devices.push({ id: i + 1, assetTag, serial, status, model });
    }
  });
  insertDevices();

  // ── Generate Assignments ──
  // Prefer matching model to student grade when assigning
  console.log('Generating device assignments...');
  const insertAssignment = db.prepare(
    `INSERT INTO device_assignments (device_id, student_id, assigned_date, returned_date, assigned_by) VALUES (?, ?, ?, ?, ?)`
  );
  const updateDeviceStudent = db.prepare(
    `UPDATE devices SET current_student_id = ? WHERE id = ?`
  );

  const activeStudents = students.filter(s => s.status === 'Active');

  // Shuffle device indices and pick ~1800 to receive assignments
  const deviceIndices = devices.map((_, i) => i);
  for (let i = deviceIndices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deviceIndices[i], deviceIndices[j]] = [deviceIndices[j], deviceIndices[i]];
  }
  const assignableDevices = deviceIndices.slice(0, 1800);

  let currentAssignmentCount = 0;

  const insertAssignments = db.transaction(() => {
    for (const di of assignableDevices) {
      const device = devices[di];
      const canBeCurrent = device.status === 'Active';

      const numAssignments = Math.random() < 0.4 ? 1 : (Math.random() < 0.7 ? 2 : 3);

      let lastReturnDate = '2022-08-15';

      for (let a = 0; a < numAssignments; a++) {
        const student = pick(activeStudents);
        const assignedDate = addDays(lastReturnDate, Math.floor(Math.random() * 30) + 1);
        const isLast = (a === numAssignments - 1);

        let returnedDate;
        if (isLast && canBeCurrent && currentAssignmentCount < 1500) {
          returnedDate = null;
          updateDeviceStudent.run(student.id, device.id);
          currentAssignmentCount++;
        } else {
          const daysAssigned = Math.floor(Math.random() * 300) + 30;
          returnedDate = addDays(assignedDate, daysAssigned);
        }

        lastReturnDate = returnedDate || addDays(assignedDate, Math.floor(Math.random() * 200) + 60);

        insertAssignment.run(device.id, student.id, assignedDate, returnedDate, pick(ASSIGNED_BY));
      }
    }
  });
  insertAssignments();

  // ── Note: damage_history is populated from ticket CSV imports, not seeded ──

  // ── Summary ──
  const counts = {
    students: db.prepare('SELECT COUNT(*) as c FROM students').get().c,
    devices: db.prepare('SELECT COUNT(*) as c FROM devices').get().c,
    assignments: db.prepare('SELECT COUNT(*) as c FROM device_assignments').get().c,
    currentAssignments: db.prepare('SELECT COUNT(*) as c FROM devices WHERE current_student_id IS NOT NULL').get().c,
  };

  // Grade breakdown
  const gradeCounts = db.prepare('SELECT grade, COUNT(*) as c FROM students GROUP BY grade ORDER BY CAST(grade AS INTEGER)').all();

  // Model breakdown
  const modelCounts = db.prepare('SELECT model, COUNT(*) as c FROM devices GROUP BY model ORDER BY model').all();

  console.log('\nSeed complete:');
  console.log(`  Students:            ${counts.students}`);
  gradeCounts.forEach(g => console.log(`    Grade ${g.grade}: ${g.c}`));
  console.log(`  Devices:             ${counts.devices}`);
  modelCounts.forEach(m => console.log(`    ${m.model}: ${m.c}`));
  console.log(`  Assignment records:  ${counts.assignments}`);
  console.log(`  Currently assigned:  ${counts.currentAssignments}`);

  db.close();
}

seed();
